import React, { Suspense, lazy, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bot,
  Calculator,
  CandlestickChart,
  Layers,
  LayoutGrid,
  Maximize2,
  RotateCcw,
  SlidersHorizontal,
  Timer,
  Type,
} from 'lucide-react';
import { countActiveKlineIndicators, useKlinePreferences, useKlineZoom, usePreferences, type BenchmarkSymbol, type KlineRange, type SubIndicator } from '../../context/PreferencesContext';
import { useWorkspaceLayout, type CanvasWidthMode, type DensityMode, type FontScaleMode } from '../../context/WorkspaceLayoutContext';
import type { CostBasisMethod } from '../../types/api';
import { Button, SectionHeader, SegmentedControl, Switch } from '../ui/Primitives';

const ChartIndicatorModal = lazy(() =>
  import('../charts/ChartIndicatorModal').then((m) => ({ default: m.ChartIndicatorModal }))
);
import {
  SETTING_ICON_TONE_STYLE as ICON_TONE_STYLE,
  SettingRow,
  SettingsAppearanceSection,
  SettingsGroup,
} from './SettingsAppearanceSection';
import { CopyAiMarkdownButton } from '../ui/CopyAiMarkdownButton';

export const SettingsPrefsTab: React.FC = () => {
  const navigate = useNavigate();
  const {
    refreshSec,
    setRefreshSec,
    benchmark,
    setBenchmark,
    ledgerMethod,
    setLedgerMethod,
  } = usePreferences();
  const {
    klineRange,
    setKlineRange,
    klineRememberZoom,
    setKlineRememberZoom,
    subInd,
    setSubInd,
    subInd2,
    klineSettings,
  } = useKlinePreferences();
  const { klineZoomScales, resetKlineZoomScales } = useKlineZoom();
  const { layout, updateAppearance, setEditMode, openFeatureManager } = useWorkspaceLayout();
  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);

  return (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <SettingsAppearanceSection />

            <SettingsGroup
              title="分析与图表默认参数"
              description="驾驶舱曲线、税批账本与 K 线看盘默认偏好"
            >
              <SettingRow
                icon={<BarChart3 className="h-4 w-4" />}
                tone="accent"
                label="默认净值对比基准"
                desc="驾驶舱净值曲线默认对比指数"
              >
                <SegmentedControl<BenchmarkSymbol>
                  size="xs"
                  value={benchmark}
                  onChange={setBenchmark}
                  options={[
                    { value: '', label: '绝对净值' },
                    { value: 'SPY', label: 'SPY' },
                    { value: 'QQQ', label: 'QQQ' },
                  ]}
                />
              </SettingRow>

              <SettingRow
                icon={<Calculator className="h-4 w-4" />}
                tone="info"
                label="前端账本税批视图默认算法"
                desc="高成本优先 HIFO 默认最小化实现税负"
              >
                <SegmentedControl<CostBasisMethod>
                  size="xs"
                  value={ledgerMethod}
                  onChange={setLedgerMethod}
                  options={[
                    { value: 'hifo', label: 'HIFO' },
                    { value: 'fifo', label: 'FIFO' },
                    { value: 'avg', label: '均价' },
                  ]}
                />
              </SettingRow>

              <SettingRow
                icon={<Timer className="h-4 w-4" />}
                tone="warning"
                label="轮询兜底间隔"
                desc="当 SSE 断开时的自动静默刷新周期"
              >
                <SegmentedControl
                  size="xs"
                  value={String(refreshSec)}
                  onChange={(v) => setRefreshSec(Number(v))}
                  options={[
                    { value: '5', label: '5s' },
                    { value: '10', label: '10s' },
                    { value: '30', label: '30s' },
                    { value: '60', label: '60s' },
                  ]}
                />
              </SettingRow>

              <SettingRow
                icon={<CandlestickChart className="h-4 w-4" />}
                tone="success"
                label="K 线默认周期 / 副图 / 指标管理"
                stackControl
              >
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <SegmentedControl<KlineRange>
                    size="xs"
                    value={klineRange}
                    onChange={setKlineRange}
                    options={[
                      { value: 'intraday', label: '分时' },
                      { value: 'day', label: '日' },
                      { value: 'week', label: '周' },
                      { value: 'month', label: '月' },
                      { value: 'quarter', label: '季' },
                      { value: 'year', label: '年' },
                      { value: '1m', label: '1分' },
                      { value: '5m', label: '5分' },
                      { value: '15m', label: '15分' },
                      { value: '30m', label: '30分' },
                      { value: '60m', label: '60分' },
                    ]}
                  />
                  <SegmentedControl<SubIndicator>
                    size="xs"
                    value={subInd}
                    onChange={setSubInd}
                    options={[
                      { value: 'none', label: '无' },
                      { value: 'macd', label: 'MACD' },
                      { value: 'rsi', label: 'RSI' },
                      { value: 'kdj', label: 'KDJ' },
                      { value: 'atr', label: 'ATR' },
                    ]}
                  />
                  <Button variant="secondary" size="xs" onClick={() => setIndicatorModalOpen(true)}>
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    管理全部指标与成本线 ({countActiveKlineIndicators(klineSettings, subInd, subInd2)})
                  </Button>
                </div>
              </SettingRow>
              <SettingRow
                icon={<Maximize2 className="h-4 w-4" />}
                tone="accent"
                label="自动保留上次图表缩放比例"
                desc="按周期（如日线、周线、分时）自动记忆上次缩放比例，切换标的和刷新后自动还原"
                inlineControl
              >
                <div className="flex items-center gap-2.5">
                  {Object.keys(klineZoomScales).length > 0 && (
                    <Button variant="ghost" size="xs" onClick={resetKlineZoomScales}>
                      <RotateCcw className="h-3 w-3" />
                      重置缩放 ({Object.keys(klineZoomScales).length})
                    </Button>
                  )}
                  <Switch
                    checked={klineRememberZoom}
                    onChange={setKlineRememberZoom}
                    label="自动保留上次图表缩放比例"
                  />
                </div>
              </SettingRow>
              {indicatorModalOpen && (
                <Suspense fallback={null}>
                  <ChartIndicatorModal open={indicatorModalOpen} onClose={() => setIndicatorModalOpen(false)} />
                </Suspense>
              )}
            </SettingsGroup>
          </div>

          {/* AI & MCP Open Integration Hub (Meridian Streamlined IA) */}
          <div className="space-y-3">
            <SectionHeader
              title="AI 助手与 MCP 开放集成"
              description="一键导出持仓 Markdown 给任意大模型，或配置只读 Token 接入 Claude / Cursor / MCP 客户端"
            />
            <div className="card-surface p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <span
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px]"
                  style={ICON_TONE_STYLE.accent}
                >
                  <Bot className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="text-[14.5px] font-semibold tracking-tight">Folio AI OpenAPI &amp; MCP Server</div>
                  <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    管理只读访问密钥、查阅 <span className="mono">/llms.txt</span> 与 <span className="mono">/mcp</span> 端点并在浏览器在线试调工具。
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <CopyAiMarkdownButton label="一键复制 Markdown" />
                <Button variant="primary" size="sm" onClick={() => navigate('/ai')}>
                  <Bot className="h-3.5 w-3.5" /> 打开 AI 集成中心
                </Button>
              </div>
            </div>
          </div>

          {/* Studio Hero + Appearance Group */}
          <div className="space-y-3">
            <SectionHeader
              title="工作台布局、尺寸与组件工作室"
              description="全局调整信息密度、画布宽度、字号比例，或进入任意页面自由增删修改组件"
            />
            <div className="hero-surface p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <span
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px]"
                    style={ICON_TONE_STYLE.accent}
                  >
                    <LayoutGrid className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold tracking-tight">模块化 12 列自由画布</div>
                    <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      支持拖拽排布、边缘拉动调宽调高、自定义监控板与目标进度器，一键切换交易员或长线投资者预设。
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setEditMode(true);
                      navigate('/cockpit');
                    }}
                  >
                    <LayoutGrid className="h-3.5 w-3.5" /> 进入驾驶舱布局编辑
                  </Button>
                  <Button variant="secondary" size="sm" onClick={openFeatureManager}>
                    <SlidersHorizontal className="h-3.5 w-3.5" /> 管理导航、预设与备份
                  </Button>
                </div>
              </div>

              <div
                className="rounded-2xl overflow-hidden divide-y md:divide-y-0 md:divide-x grid grid-cols-1 md:grid-cols-3"
                style={{
                  backgroundColor: 'var(--surface)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                  borderColor: 'var(--border)',
                }}
              >
                <div className="p-4 flex flex-col justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style={ICON_TONE_STYLE.accent}>
                      <Layers className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[13.5px] font-semibold">界面信息密度</div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>全局卡片边距与表格紧凑度</div>
                    </div>
                  </div>
                  <SegmentedControl<DensityMode>
                    size="xs"
                    block
                    value={layout.appearance.density}
                    onChange={(d) => updateAppearance({ density: d })}
                    options={[
                      { value: 'compact', label: '紧凑' },
                      { value: 'comfortable', label: '均衡' },
                      { value: 'spacious', label: '宽松' },
                    ]}
                  />
                </div>

                <div className="p-4 flex flex-col justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style={ICON_TONE_STYLE.info}>
                      <Maximize2 className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[13.5px] font-semibold">主画布宽度</div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>适配笔记本或超宽屏</div>
                    </div>
                  </div>
                  <SegmentedControl<CanvasWidthMode>
                    size="xs"
                    block
                    value={layout.appearance.canvasWidth}
                    onChange={(cw) => updateAppearance({ canvasWidth: cw })}
                    options={[
                      { value: 'standard', label: '标准' },
                      { value: 'wide', label: '宽屏' },
                      { value: 'full', label: '全宽' },
                    ]}
                  />
                </div>

                <div className="p-4 flex flex-col justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style={ICON_TONE_STYLE.success}>
                      <Type className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[13.5px] font-semibold">全局字号比例</div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>等比缩放文字与数字</div>
                    </div>
                  </div>
                  <SegmentedControl<FontScaleMode>
                    size="xs"
                    block
                    value={layout.appearance.fontScale}
                    onChange={(fs) => updateAppearance({ fontScale: fs })}
                    options={[
                      { value: 'sm', label: '小' },
                      { value: 'md', label: '标准' },
                      { value: 'lg', label: '大' },
                    ]}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
  );
};
