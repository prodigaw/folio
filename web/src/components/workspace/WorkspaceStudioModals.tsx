import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  LayoutGrid,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  getWidgetMinSpan,
  LAYOUT_PRESETS,
  useWorkspaceLayout,
  type CanvasWidthMode,
  type DensityMode,
  type FontScaleMode,
  type PageKey,
  type WidgetAccent,
  type WidgetSizePreset,
  type WidgetSpan,
  type WidgetType,
} from '../../context/WorkspaceLayoutContext';
import { getCatalogMeta, WIDGET_CATALOG } from '../../context/workspaceLayoutCatalog';
import { usePreferences } from '../../context/PreferencesContext';
import { safeExternalUrl, safeInternalRoute } from '../../utils/url';
import { Badge, Button, EmptyState, IconButton, Modal, SegmentedControl, Switch } from '../ui/Primitives';

const PAGE_LABELS: Record<PageKey, string> = {
  cockpit: '驾驶舱',
  portfolio: '持仓组合',
  research: '个股投研',
  ledger: '账本与分红',
  radar: '市场雷达',
};

const ACCENT_DOT_COLOR: Record<WidgetAccent, string | undefined> = {
  none: undefined,
  blue: 'var(--accent)',
  emerald: 'var(--status-success)',
  amber: 'var(--status-warning)',
  rose: 'var(--status-danger)',
};

export const WorkspaceStudioModals: React.FC = () => {
  return (
    <>
      <WidgetCatalogModal />
      <WidgetEditorModal />
      <FeatureManagerModal />
    </>
  );
};

/* =========================================================================
 * 1. Widget Catalog Modal — Add built-in or custom widgets to current page
 * ========================================================================= */
const WidgetCatalogModal: React.FC = () => {
  const { layout, catalogPage, closeCatalog, addWidget } = useWorkspaceLayout();
  const { toast } = usePreferences();
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<'recommended' | 'custom' | 'all'>('recommended');

  useEffect(() => {
    if (catalogPage) {
      setSearch('');
      setCatFilter('recommended');
    }
  }, [catalogPage]);

  const page = catalogPage;
  const existingTypes = useMemo(() => {
    if (!page) return new Set<WidgetType>();
    return new Set((layout.pages[page] ?? []).map((w) => w.type));
  }, [layout.pages, page]);

  const items = useMemo(() => {
    if (!page) return [];
    const q = search.trim().toLowerCase();
    return WIDGET_CATALOG.filter((m) => {
      const supported = m.pages.includes(page);
      if (!supported) return false;
      if (catFilter === 'custom' && m.category !== 'custom') return false;
      if (catFilter === 'recommended' && m.category === 'custom') return false;
      if (q) {
        return m.name.toLowerCase().includes(q) || m.description.toLowerCase().includes(q) || m.type.includes(q);
      }
      return true;
    });
  }, [page, catFilter, search]);

  if (!page) return null;

  return (
    <Modal open onClose={closeCatalog} title={`添加组件至「${PAGE_LABELS[page]}」`} maxWidth="max-w-2xl">
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <SegmentedControl<'recommended' | 'custom' | 'all'>
            size="sm"
            value={catFilter}
            onChange={setCatFilter}
            options={[
              { value: 'recommended', label: '本页金融组件' },
              { value: 'custom', label: '自定义功能组件' },
              { value: 'all', label: '全部可用' },
            ]}
          />

          <div className="relative flex-1 sm:max-w-[230px]">
            <Search
              className="pointer-events-none h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索组件名称或功能…"
              className="field h-9 pl-9 pr-3 text-xs"
            />
          </div>
        </div>

        {items.length === 0 ? (
          <EmptyState
            icon={<Search className="h-5 w-5" />}
            title="未找到匹配的组件"
            description="尝试切换分类标签或使用其他关键词搜索"
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[58vh] overflow-y-auto pr-0.5">
            {items.map((meta) => {
              const alreadyAdded = existingTypes.has(meta.type) && !meta.allowMultiple;
              return (
                <div
                  key={meta.type}
                  className="rounded-2xl p-4 flex flex-col justify-between gap-3.5"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-[14px] leading-snug">{meta.name}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {meta.category === 'custom' && <Badge tone="accent">自定义</Badge>}
                        <Badge tone="neutral" className="num">
                          {meta.defaultSpan}/12列
                        </Badge>
                      </div>
                    </div>
                    <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      {meta.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-1">
                    {/* Visual 12-col span proportion bar */}
                    <div
                      className="h-1.5 flex-1 max-w-[88px] rounded-full overflow-hidden"
                      style={{ backgroundColor: 'var(--surface-inset)' }}
                      title={`默认宽度 ${meta.defaultSpan}/12 列`}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${(meta.defaultSpan / 12) * 100}%`,
                          backgroundColor: alreadyAdded ? 'var(--text-muted)' : 'var(--accent)',
                        }}
                      />
                    </div>

                    <Button
                      variant={alreadyAdded ? 'secondary' : 'primary'}
                      size="sm"
                      disabled={alreadyAdded}
                      onClick={() => {
                        addWidget(page, meta.type, {
                          span: meta.defaultSpan,
                          size: meta.defaultSize,
                          config: meta.defaultConfig,
                        });
                        toast(`已添加「${meta.name}」到${PAGE_LABELS[page]}`, 'success');
                      }}
                    >
                      {alreadyAdded ? (
                        <>
                          <Check className="h-3.5 w-3.5" /> 已在页面中
                        </>
                      ) : (
                        <>
                          <Plus className="h-3.5 w-3.5" /> 添加到页面
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
};

/* =========================================================================
 * 2. Widget Editor Modal — Modify title, size, height, accent & features
 * ========================================================================= */
const WidgetEditorModal: React.FC = () => {
  const {
    layout,
    editingWidget,
    closeWidgetEditor,
    updateWidget,
    removeWidget,
    toggleKpiItem,
    moveKpiItem,
    renameKpiItem,
  } = useWorkspaceLayout();
  const { toast } = usePreferences();

  const widget = useMemo(() => {
    if (!editingWidget) return null;
    return (layout.pages[editingWidget.page] ?? []).find((w) => w.id === editingWidget.widgetId) ?? null;
  }, [layout.pages, editingWidget]);

  const meta = widget ? getCatalogMeta(widget.type) : undefined;

  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [span, setSpan] = useState<WidgetSpan>(6);
  const [size, setSize] = useState<WidgetSizePreset>('auto');
  const [customHeight, setCustomHeight] = useState<string>('');
  const [accent, setAccent] = useState<WidgetAccent>('none');
  const [itemLimit, setItemLimit] = useState<number>(6);
  const [compactHero, setCompactHero] = useState<boolean>(true);
  const [showSubChart, setShowSubChart] = useState<boolean>(true);
  const [showAttribution, setShowAttribution] = useState<boolean>(true);
  // Custom widget fields
  const [symbolsText, setSymbolsText] = useState('');
  const [memoContent, setMemoContent] = useState('');
  const [goalMetric, setGoalMetric] = useState<'total_assets' | 'annual_dividend' | 'cash'>('total_assets');
  const [goalTarget, setGoalTarget] = useState<number>(250000);
  const [goalNote, setGoalNote] = useState('');
  const [shortcuts, setShortcuts] = useState<
    Array<{ id: string; label: string; target: string; kind: 'route' | 'external' | 'action' }>
  >([]);

  useEffect(() => {
    if (!widget) return;
    setTitle(widget.title ?? '');
    setSubtitle(widget.subtitle ?? '');
    setSpan(widget.span);
    setSize(widget.size);
    setCustomHeight(widget.customHeight ? String(widget.customHeight) : '');
    setAccent(widget.accent ?? 'none');
    setItemLimit(Number(widget.config?.itemLimit ?? 6));
    setCompactHero(widget.config?.compactHero !== false);
    setShowSubChart(widget.config?.showSubChart !== false);
    setShowAttribution(widget.config?.showAttribution !== false);
    setSymbolsText(Array.isArray(widget.config?.symbols) ? (widget.config?.symbols as string[]).join(', ') : '');
    setMemoContent(typeof widget.config?.content === 'string' ? widget.config.content : '');
    setGoalMetric((widget.config?.metric as 'total_assets' | 'annual_dividend' | 'cash') || 'total_assets');
    setGoalTarget(Number(widget.config?.target ?? 250000));
    setGoalNote(typeof widget.config?.note === 'string' ? widget.config.note : '');
    setShortcuts(
      Array.isArray(widget.config?.links)
        ? (widget.config?.links as Array<{
            id: string;
            label: string;
            target: string;
            kind: 'route' | 'external' | 'action';
          }>)
        : []
    );
  }, [widget]);

  if (!editingWidget || !widget) return null;

  const hasItemLimit = [
    'catalysts',
    'movers',
    'recent_orders',
    'top_holdings',
    'portfolio_sectors',
    'portfolio_xray_stocks',
    'radar_news',
    'radar_movers',
    'radar_spx',
  ].includes(widget.type);

  const handleSave = () => {
    const parsedHeight = customHeight.trim() ? Math.max(160, Math.min(960, Math.round(Number(customHeight)))) : null;
    const nextConfig: Record<string, unknown> = { ...(widget.config ?? {}) };
    if (hasItemLimit) {
      nextConfig.itemLimit = Math.max(2, Math.min(30, Math.round(itemLimit)));
    }
    if (widget.type === 'equity_curve') {
      nextConfig.compactHero = compactHero;
      nextConfig.showSubChart = showSubChart;
      nextConfig.showAttribution = showAttribution;
    }
    if (widget.type === 'custom_watchlist') {
      nextConfig.symbols = symbolsText
        .split(/[\s,，]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    }
    if (widget.type === 'custom_memo') {
      nextConfig.content = memoContent;
    }
    if (widget.type === 'custom_goal') {
      nextConfig.metric = goalMetric;
      nextConfig.target = Math.max(1, Number(goalTarget) || 100000);
      nextConfig.note = goalNote.trim() || '里程碑进度追踪';
    }
    if (widget.type === 'custom_shortcuts') {
      const validActions = new Set(['action:sync', 'action:trade', 'action:privacy', 'action:theme']);
      const cleaned = [];
      let blockedCount = 0;
      for (const sc of shortcuts) {
        const label = sc.label.trim().slice(0, 48);
        const rawTarget = sc.target.trim();
        if (!label || !rawTarget) continue;
        if (sc.kind === 'external') {
          const safe = safeExternalUrl(rawTarget);
          if (!safe) {
            blockedCount++;
            continue;
          }
          cleaned.push({ ...sc, label, target: safe });
        } else if (sc.kind === 'action') {
          if (!validActions.has(rawTarget)) {
            blockedCount++;
            continue;
          }
          cleaned.push({ ...sc, label, target: rawTarget });
        } else {
          const safeRoute = safeInternalRoute(rawTarget, '');
          if (!safeRoute) {
            blockedCount++;
            continue;
          }
          cleaned.push({ ...sc, label, target: safeRoute });
        }
      }
      if (blockedCount > 0) {
        toast(`已过滤 ${blockedCount} 条不合法或非安全协议的快捷入口`, 'warning');
      }
      nextConfig.links = cleaned.slice(0, 24);
    }

    updateWidget(editingWidget.page, widget.id, {
      title: title.trim() || undefined,
      subtitle: subtitle.trim() || undefined,
      span,
      size,
      customHeight: Number.isFinite(parsedHeight) ? parsedHeight : null,
      accent,
      config: nextConfig,
    });
    toast(`已更新组件「${title.trim() || meta?.name || widget.type}」`, 'success');
    closeWidgetEditor();
  };

  return (
    <Modal open onClose={closeWidgetEditor} title={`修改组件与功能 · ${meta?.name || widget.type}`} maxWidth="max-w-xl">
      <div className="space-y-4 text-[13px]">
        {/* Basic Title & Subtitle */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              自定义标题（留空使用默认）
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={meta?.name}
              className="field"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              自定义副标题
            </label>
            <input
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              placeholder="可选说明文字…"
              className="field"
            />
          </div>
        </div>

        {/* Size Controls: 12-Col Width, Size Preset, Exact Height */}
        <div
          className="rounded-2xl p-4 space-y-4"
          style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
        >
          <div>
            <div className="text-xs font-semibold mb-2 flex items-center justify-between gap-2" style={{ color: 'var(--text-secondary)' }}>
              <span>组件列宽（12 列响应式栅格）</span>
              {getWidgetMinSpan(widget.type) > 3 && (
                <span className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>
                  最低 {getWidgetMinSpan(widget.type)}/12 列以保证可读性
                </span>
              )}
            </div>
            <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
              {([3, 4, 5, 6, 7, 8, 9, 12] as WidgetSpan[]).map((sp) => {
                const active = span === sp;
                const lockedBelowMin = sp < getWidgetMinSpan(widget.type);
                return (
                  <button
                    key={sp}
                    type="button"
                    disabled={lockedBelowMin}
                    title={lockedBelowMin ? `该组件最低需要 ${getWidgetMinSpan(widget.type)}/12 列` : `设为 ${sp}/12 列`}
                    onClick={() => setSpan(sp)}
                    className="press num rounded-xl py-2 px-1 text-center text-xs font-semibold cursor-pointer transition-colors disabled:opacity-35 disabled:cursor-not-allowed"
                    style={
                      active
                        ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
                        : {
                            backgroundColor: 'var(--surface)',
                            color: 'var(--text-secondary)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                  >
                    <div>{sp}/12</div>
                    <div className="text-[10.5px] opacity-75">{Math.round((sp / 12) * 100)}%</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>
                图表/组件高度档位
              </div>
              <SegmentedControl<WidgetSizePreset>
                size="xs"
                block
                value={size}
                onChange={(k) => {
                  setSize(k);
                  setCustomHeight('');
                }}
                options={[
                  { value: 'auto', label: '自动' },
                  { value: 'sm', label: '小' },
                  { value: 'md', label: '中' },
                  { value: 'lg', label: '大' },
                  { value: 'xl', label: '特大' },
                ]}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>
                固定像素高度 (px，留空自适应)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={160}
                  max={960}
                  step={20}
                  value={customHeight}
                  onChange={(e) => setCustomHeight(e.target.value)}
                  placeholder="自动"
                  className="field num h-9 w-32"
                />
                {customHeight && (
                  <Button variant="ghost" size="xs" onClick={() => setCustomHeight('')}>
                    清除
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>
              顶部强调色条
            </div>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['none', '无'],
                  ['blue', '主题紫蓝'],
                  ['emerald', '翡翠绿'],
                  ['amber', '琥珀金'],
                  ['rose', '警示红'],
                ] as Array<[WidgetAccent, string]>
              ).map(([ac, lbl]) => {
                const active = accent === ac;
                const dotColor = ACCENT_DOT_COLOR[ac];
                return (
                  <button
                    key={ac}
                    type="button"
                    onClick={() => setAccent(ac)}
                    className="press inline-flex items-center gap-1.5 rounded-full px-3 h-8 text-xs font-semibold cursor-pointer transition-colors"
                    style={
                      active
                        ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
                        : {
                            backgroundColor: 'var(--surface)',
                            color: 'var(--text-secondary)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                  >
                    {dotColor && (
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: active ? 'var(--accent-contrast)' : dotColor }}
                      />
                    )}
                    <span>{lbl}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Widget-specific Feature Settings */}
        {widget.type === 'kpi_ribbon' && (
          <div
            className="rounded-2xl p-4 space-y-2.5"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              KPI 指标卡片管理（增删、排序、改名）
            </div>
            <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
              {layout.features.cockpitKpis.map((kpi, idx) => (
                <div
                  key={kpi.key}
                  className="flex items-center justify-between gap-2 rounded-xl px-3 py-2"
                  style={{ backgroundColor: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <input
                    type="text"
                    value={kpi.label}
                    onChange={(e) => renameKpiItem(kpi.key, e.target.value)}
                    className="field h-8 flex-1 text-xs"
                  />
                  <div className="flex items-center gap-1 shrink-0">
                    <IconButton
                      size="sm"
                      label="上移指标"
                      disabled={idx === 0}
                      onClick={() => moveKpiItem(kpi.key, -1)}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </IconButton>
                    <IconButton
                      size="sm"
                      label="下移指标"
                      disabled={idx === layout.features.cockpitKpis.length - 1}
                      onClick={() => moveKpiItem(kpi.key, 1)}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </IconButton>
                    <Switch checked={kpi.enabled} onChange={() => toggleKpiItem(kpi.key)} label={kpi.label} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {widget.type === 'equity_curve' && (
          <div
            className="rounded-2xl overflow-hidden divide-y"
            style={{
              backgroundColor: 'var(--surface-subtle)',
              boxShadow: 'inset 0 0 0 1px var(--border)',
              borderColor: 'var(--border)',
            }}
          >
            <div className="px-4 py-2.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              总资产曲线功能模块开关
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <span>紧凑顶部总资产抬头（适合 8 列并排布局）</span>
              <Switch checked={compactHero} onChange={setCompactHero} label="紧凑顶部总资产抬头" />
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <span>显示底部回撤 / 现金水位 / 月度归因副图</span>
              <Switch checked={showSubChart} onChange={setShowSubChart} label="显示底部副图" />
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <span>显示底部 4 维绩效归因卡片矩阵</span>
              <Switch checked={showAttribution} onChange={setShowAttribution} label="显示底部绩效归因卡片矩阵" />
            </div>
          </div>
        )}

        {hasItemLimit && (
          <div
            className="rounded-2xl p-4 flex items-center justify-between gap-3"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div>
              <div className="font-semibold">列表展示条数上限</div>
              <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                控制组件内展示的项目数量（2 – 30）
              </div>
            </div>
            <input
              type="number"
              min={2}
              max={30}
              value={itemLimit}
              onChange={(e) => setItemLimit(Number(e.target.value))}
              className="field num h-9 w-24 text-center"
            />
          </div>
        )}

        {widget.type === 'custom_watchlist' && (
          <div
            className="rounded-2xl p-4 space-y-2"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              关注美股代码列表（逗号或空格分隔）
            </label>
            <input
              type="text"
              value={symbolsText}
              onChange={(e) => setSymbolsText(e.target.value)}
              placeholder="NVDA, AAPL, MSFT, VOO, QQQ"
              className="field num uppercase"
            />
          </div>
        )}

        {widget.type === 'custom_memo' && (
          <div
            className="rounded-2xl p-4 space-y-2"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              备忘录正文内容
            </label>
            <textarea
              rows={4}
              value={memoContent}
              onChange={(e) => setMemoContent(e.target.value)}
              className="field min-h-[112px] py-2.5 resize-y"
            />
          </div>
        )}

        {widget.type === 'custom_goal' && (
          <div
            className="rounded-2xl p-4 space-y-3"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              目标追踪指标与金额
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                  追踪指标
                </label>
                <select
                  value={goalMetric}
                  onChange={(e) => setGoalMetric(e.target.value as 'total_assets' | 'annual_dividend' | 'cash')}
                  className="field"
                >
                  <option value="total_assets">含现金总净资产</option>
                  <option value="annual_dividend">预估年化现金股息</option>
                  <option value="cash">账户现金储备</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                  目标金额 (USD)
                </label>
                <input
                  type="number"
                  min={1}
                  value={goalTarget}
                  onChange={(e) => setGoalTarget(Number(e.target.value))}
                  className="field num"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                目标备注
              </label>
              <input
                type="text"
                value={goalNote}
                onChange={(e) => setGoalNote(e.target.value)}
                placeholder="例如：2027 年组合里程碑"
                className="field"
              />
            </div>
          </div>
        )}

        {widget.type === 'custom_shortcuts' && (
          <div
            className="rounded-2xl p-4 space-y-3"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                自定义快捷入口列表
              </span>
              <Button
                variant="soft"
                size="xs"
                onClick={() =>
                  setShortcuts((prev) => [
                    ...prev,
                    { id: `lnk-${Date.now().toString(36)}`, label: '新快捷入口', target: '/research/AAPL', kind: 'route' },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" /> 添加按钮
              </Button>
            </div>
            <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
              {shortcuts.map((sc, i) => (
                <div
                  key={sc.id}
                  className="rounded-xl p-2.5 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                  style={{ backgroundColor: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <input
                    type="text"
                    value={sc.label}
                    onChange={(e) =>
                      setShortcuts((prev) => prev.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)))
                    }
                    placeholder="按钮名称"
                    className="field h-8 text-xs sm:col-span-4"
                  />
                  <select
                    value={sc.kind}
                    onChange={(e) =>
                      setShortcuts((prev) =>
                        prev.map((x, idx) =>
                          idx === i ? { ...x, kind: e.target.value as 'route' | 'external' | 'action' } : x
                        )
                      )
                    }
                    className="field h-8 text-xs sm:col-span-3 px-2"
                  >
                    <option value="route">站内路由</option>
                    <option value="external">外部链接</option>
                    <option value="action">系统动作</option>
                  </select>
                  <div className="flex items-center gap-1.5 sm:col-span-5">
                    <input
                      type="text"
                      value={sc.target}
                      onChange={(e) =>
                        setShortcuts((prev) => prev.map((x, idx) => (idx === i ? { ...x, target: e.target.value } : x)))
                      }
                      placeholder="/research/NVDA 或 action:sync"
                      className="field h-8 text-xs num flex-1"
                    />
                    <button
                      type="button"
                      aria-label="删除快捷入口"
                      onClick={() => setShortcuts((prev) => prev.filter((_, idx) => idx !== i))}
                      className="press inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl hover:bg-[var(--status-danger-soft)] cursor-pointer"
                      style={{ color: 'var(--status-danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              可用系统动作：<code className="mono">action:sync</code>（全量同步）、
              <code className="mono">action:trade</code>（打开下单）、
              <code className="mono">action:privacy</code>（隐私遮罩）、
              <code className="mono">action:theme</code>（切换主题）
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
          <Button
            variant="danger"
            size="sm"
            onClick={() => {
              removeWidget(editingWidget.page, widget.id);
              toast('已删除该组件', 'info');
            }}
          >
            <Trash2 className="h-3.5 w-3.5" /> 删除组件
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="md" onClick={closeWidgetEditor}>
              取消
            </Button>
            <Button variant="primary" size="md" onClick={handleSave}>
              保存修改
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

/* =========================================================================
 * 3. Feature & Global Sizing Manager Modal
 * ========================================================================= */
const FeatureManagerModal: React.FC = () => {
  const {
    layout,
    featureManagerOpen,
    closeFeatureManager,
    updateAppearance,
    updateTopBar,
    toggleNavItem,
    moveNavItem,
    renameNavItem,
    applyPreset,
    resetAllLayouts,
    exportConfigJson,
    importConfigJson,
  } = useWorkspaceLayout();
  const { toast, confirm } = usePreferences();

  const [tab, setTab] = useState<'sizing' | 'features' | 'backup'>('sizing');
  const [importText, setImportText] = useState('');

  if (!featureManagerOpen) return null;

  const handleCopyExport = async () => {
    const json = exportConfigJson();
    try {
      await navigator.clipboard.writeText(json);
      toast('工作台布局配置 JSON 已复制到剪贴板', 'success');
    } catch {
      setImportText(json);
      toast('已生成配置 JSON，请手动复制下方内容', 'info');
    }
  };

  const handleDownloadExport = () => {
    const blob = new Blob([exportConfigJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'folio-workspace-layout.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已下载工作台布局配置文件', 'success');
  };

  const handleImport = () => {
    if (!importText.trim()) return;
    const res = importConfigJson(importText);
    if (res.ok) {
      toast('已成功导入并应用工作台布局与功能配置', 'success');
      setImportText('');
    } else {
      toast(res.error || '导入失败', 'danger');
    }
  };

  const handleResetAll = async () => {
    const ok = await confirm({
      title: '重置全部工作台布局与功能',
      message: '确认将所有页面的组件排布、尺寸、自定义组件及导航功能恢复为默认「均衡全景」方案？',
      confirmLabel: '确认重置',
      danger: true,
    });
    if (!ok) return;
    resetAllLayouts();
    toast('已恢复工作台默认布局与功能设置', 'success');
  };

  return (
    <Modal open onClose={closeFeatureManager} title="工作台功能、导航与全局尺寸管理" maxWidth="max-w-2xl">
      <div className="space-y-5 text-[13px]">
        <SegmentedControl<'sizing' | 'features' | 'backup'>
          size="sm"
          block
          value={tab}
          onChange={setTab}
          options={[
            { value: 'sizing', label: '全局尺寸与预设' },
            { value: 'features', label: '导航与顶部功能' },
            { value: 'backup', label: '配置导入 / 导出' },
          ]}
        />

        {tab === 'sizing' && (
          <div className="space-y-5">
            <div
              className="rounded-2xl overflow-hidden divide-y"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
                borderColor: 'var(--border)',
              }}
            >
              <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div>
                  <div className="font-semibold text-[14px]">界面信息密度</div>
                  <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    调整全局卡片边距、栅格间距与表格行高
                  </div>
                </div>
                <SegmentedControl<DensityMode>
                  size="xs"
                  value={layout.appearance.density}
                  onChange={(d) => updateAppearance({ density: d })}
                  options={[
                    { value: 'compact', label: '紧凑高密' },
                    { value: 'comfortable', label: '均衡默认' },
                    { value: 'spacious', label: '宽松舒展' },
                  ]}
                />
              </div>

              <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div>
                  <div className="font-semibold text-[14px]">主画布最大宽度</div>
                  <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    适配笔记本、超宽屏或多屏并排监控
                  </div>
                </div>
                <SegmentedControl<CanvasWidthMode>
                  size="xs"
                  value={layout.appearance.canvasWidth}
                  onChange={(cw) => updateAppearance({ canvasWidth: cw })}
                  options={[
                    { value: 'standard', label: '标准 1360px' },
                    { value: 'wide', label: '宽屏 1680px' },
                    { value: 'full', label: '100% 全宽' },
                  ]}
                />
              </div>

              <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div>
                  <div className="font-semibold text-[14px]">全局字号比例</div>
                  <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    等比微调工作台文字与数字尺寸
                  </div>
                </div>
                <SegmentedControl<FontScaleMode>
                  size="xs"
                  value={layout.appearance.fontScale}
                  onChange={(fs) => updateAppearance({ fontScale: fs })}
                  options={[
                    { value: 'sm', label: '小 (90%)' },
                    { value: 'md', label: '标准 (100%)' },
                    { value: 'lg', label: '大 (106%)' },
                  ]}
                />
              </div>

              <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div>
                  <div className="font-semibold text-[14px]">左侧导航栏宽度</div>
                  <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    也可在桌面端直接拖拽侧边栏右边缘调整
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={200}
                    max={300}
                    step={4}
                    value={layout.appearance.sidebarWidth}
                    onChange={(e) => updateAppearance({ sidebarWidth: Number(e.target.value) })}
                    className="w-36 accent-[var(--accent)] cursor-pointer"
                  />
                  <Badge tone="neutral" className="num">
                    {layout.appearance.sidebarWidth}px
                  </Badge>
                </div>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 一键切换布局预设
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {LAYOUT_PRESETS.map((pr) => {
                  const active = layout.activePreset === pr.id;
                  return (
                    <button
                      key={pr.id}
                      type="button"
                      onClick={() => {
                        applyPreset(pr.id);
                        toast(`已应用「${pr.label}」布局方案`, 'success');
                      }}
                      className="press rounded-2xl p-4 text-left cursor-pointer transition-all"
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
                      <div className="flex items-center justify-between gap-2 font-semibold text-[14px]">
                        <span>{pr.label}</span>
                        {active && (
                          <Badge tone="accent" dot>
                            当前使用
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs mt-1.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {pr.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {tab === 'features' && (
          <div className="space-y-5">
            <div className="space-y-2.5">
              <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                <LayoutGrid className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                左侧栏与移动底栏导航模块（开关 / 排序 / 改名）
              </div>
              <div className="space-y-2">
                {layout.features.navItems.map((nav, idx) => (
                  <div
                    key={nav.id}
                    className="flex items-center justify-between gap-2.5 rounded-2xl px-3.5 py-2.5"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <input
                      type="text"
                      value={nav.label}
                      onChange={(e) => renameNavItem(nav.id, e.target.value)}
                      aria-label={`导航名称 ${nav.id}`}
                      className="field h-9 flex-1 text-[13px] font-medium"
                    />
                    <span className="mono text-xs hidden sm:inline px-1.5" style={{ color: 'var(--text-muted)' }}>
                      {nav.to}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <IconButton
                        size="sm"
                        label={`上移 ${nav.label}`}
                        disabled={idx === 0}
                        onClick={() => moveNavItem(nav.id, -1)}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </IconButton>
                      <IconButton
                        size="sm"
                        label={`下移 ${nav.label}`}
                        disabled={idx === layout.features.navItems.length - 1}
                        onClick={() => moveNavItem(nav.id, 1)}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </IconButton>
                      <Switch checked={nav.enabled} onChange={() => toggleNavItem(nav.id)} label={nav.label} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                <SlidersHorizontal className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 顶部脉冲条功能开关
              </div>
              <div
                className="rounded-2xl overflow-hidden divide-y"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                  borderColor: 'var(--border)',
                }}
              >
                <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                  <span>大盘实时指数脉冲条 (标普500 / 纳指100 / VIX)</span>
                  <Switch
                    checked={layout.features.topBar.showMarketIndices}
                    onChange={(v) => updateTopBar({ showMarketIndices: v })}
                    label="大盘实时指数脉冲条"
                  />
                </div>
                <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                  <span>全局券商账户范围切换器</span>
                  <Switch
                    checked={layout.features.topBar.showAccountScope}
                    onChange={(v) => updateTopBar({ showAccountScope: v })}
                    label="全局券商账户范围切换器"
                  />
                </div>
                <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                  <span>SSE 实时推送状态指示徽标</span>
                  <Switch
                    checked={layout.features.topBar.showSseBadge}
                    onChange={(v) => updateTopBar({ showSseBadge: v })}
                    label="SSE 实时推送状态指示徽标"
                  />
                </div>
                <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                  <span>顶部「下单」快捷按钮</span>
                  <Switch
                    checked={layout.features.topBar.showQuickTrade}
                    onChange={(v) => updateTopBar({ showQuickTrade: v })}
                    label="顶部下单快捷按钮"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'backup' && (
          <div className="space-y-4">
            <div
              className="rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div>
                <div className="font-semibold text-[14px]">导出或重置当前布局</div>
                <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  备份你的自定义排布、快捷入口与组件配置到 JSON 文件
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void handleCopyExport()}>
                  <Copy className="h-3.5 w-3.5" /> 复制当前配置 JSON
                </Button>
                <Button variant="secondary" size="sm" onClick={handleDownloadExport}>
                  <Download className="h-3.5 w-3.5" /> 下载配置文件
                </Button>
                <Button variant="danger" size="sm" onClick={() => void handleResetAll()}>
                  <RotateCcw className="h-3.5 w-3.5" /> 全部恢复默认
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                粘贴配置 JSON 以导入并覆盖当前布局
              </label>
              <textarea
                rows={6}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="在此粘贴导出的 JSON 配置…"
                className="field mono min-h-[148px] py-3 text-xs resize-y"
              />
              <div className="flex justify-end pt-1">
                <Button variant="primary" size="md" disabled={!importText.trim()} onClick={handleImport}>
                  <Upload className="h-4 w-4" /> 导入配置并生效
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
