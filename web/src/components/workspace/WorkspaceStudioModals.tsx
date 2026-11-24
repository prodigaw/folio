import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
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
  getCatalogMeta,
  LAYOUT_PRESETS,
  useWorkspaceLayout,
  WIDGET_CATALOG,
  type CanvasWidthMode,
  type DensityMode,
  type FontScaleMode,
  type PageKey,
  type WidgetAccent,
  type WidgetSizePreset,
  type WidgetSpan,
  type WidgetType,
} from '../../context/WorkspaceLayoutContext';
import { usePreferences } from '../../context/PreferencesContext';
import { Badge, Button, Modal, SegmentedControl, Switch } from '../ui/Primitives';

const PAGE_LABELS: Record<PageKey, string> = {
  cockpit: '驾驶舱',
  portfolio: '持仓组合',
  research: '个股投研',
  ledger: '账本与分红',
  radar: '市场雷达',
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl<'recommended' | 'custom' | 'all'>
            size="xs"
            value={catFilter}
            onChange={setCatFilter}
            options={[
              { value: 'recommended', label: '本页金融组件' },
              { value: 'custom', label: '自定义功能组件' },
              { value: 'all', label: '全部可用' },
            ]}
          />

          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索组件名称或功能…"
              className="h-8 w-full rounded-lg pl-8 pr-2.5 text-xs outline-none"
              style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[55vh] overflow-y-auto pr-1">
          {items.map((meta) => {
            const alreadyAdded = existingTypes.has(meta.type) && !meta.allowMultiple;
            return (
              <div
                key={meta.type}
                className="rounded-xl p-3 flex flex-col justify-between gap-2.5"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-xs">{meta.name}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {meta.category === 'custom' && <Badge tone="info">自定义</Badge>}
                      <Badge tone="neutral">{meta.defaultSpan}/12列</Badge>
                    </div>
                  </div>
                  <p className="text-[11px] mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    {meta.description}
                  </p>
                </div>

                <div className="flex items-center justify-end">
                  <Button
                    variant={alreadyAdded ? 'secondary' : 'primary'}
                    size="xs"
                    disabled={alreadyAdded}
                    onClick={() => {
                      addWidget(page, meta.type);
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
  const [shortcuts, setShortcuts] = useState<Array<{ id: string; label: string; target: string; kind: 'route' | 'external' | 'action' }>>([]);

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
        ? (widget.config?.links as Array<{ id: string; label: string; target: string; kind: 'route' | 'external' | 'action' }>)
        : []
    );
  }, [widget]);

  if (!editingWidget || !widget) return null;

  const hasItemLimit = ['catalysts', 'movers', 'recent_orders', 'top_holdings', 'portfolio_sectors', 'portfolio_xray_stocks', 'radar_news', 'radar_movers', 'radar_spx'].includes(
    widget.type
  );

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
      nextConfig.links = shortcuts.filter((s) => s.label.trim() && s.target.trim());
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
      <div className="space-y-4 text-xs">
        {/* Basic Title & Subtitle */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-medium mb-1">自定义标题（留空使用默认）</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={meta?.name}
              className="h-9 w-full rounded-xl px-3 outline-none"
              style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
            />
          </div>
          <div>
            <label className="block font-medium mb-1">自定义副标题</label>
            <input
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              placeholder="可选说明文字…"
              className="h-9 w-full rounded-xl px-3 outline-none"
              style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
            />
          </div>
        </div>

        {/* Size Controls: 12-Col Width, Size Preset, Exact Height */}
        <div className="rounded-xl p-3 space-y-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
          <div>
            <div className="font-semibold mb-1.5">组件列宽（12 列响应式栅格）</div>
            <div className="flex flex-wrap gap-1.5">
              {([3, 4, 5, 6, 7, 8, 9, 12] as WidgetSpan[]).map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => setSpan(sp)}
                  className="num rounded-lg px-3 py-1.5 font-semibold cursor-pointer"
                  style={
                    span === sp
                      ? { backgroundColor: 'var(--accent)', color: '#fff' }
                      : { backgroundColor: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }
                  }
                >
                  {sp}/12 ({Math.round((sp / 12) * 100)}%)
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="font-semibold mb-1.5">图表/组件高度档位</div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    ['auto', '自动'],
                    ['sm', '小'],
                    ['md', '中'],
                    ['lg', '大'],
                    ['xl', '特大'],
                  ] as Array<[WidgetSizePreset, string]>
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setSize(k);
                      setCustomHeight('');
                    }}
                    className="rounded-lg px-2.5 py-1 font-medium cursor-pointer"
                    style={
                      !customHeight && size === k
                        ? { backgroundColor: 'var(--accent)', color: '#fff' }
                        : { backgroundColor: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block font-semibold mb-1.5">固定像素高度 (px，留空自适应)</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={180}
                  max={920}
                  step={20}
                  value={customHeight}
                  onChange={(e) => setCustomHeight(e.target.value)}
                  placeholder="自动"
                  className="num h-8 w-28 rounded-lg px-2.5 outline-none"
                  style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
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
            <div className="font-semibold mb-1.5">顶部强调色条</div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['none', '无'],
                  ['blue', '主题蓝'],
                  ['emerald', '翡翠绿'],
                  ['amber', '琥珀金'],
                  ['rose', '警示红'],
                ] as Array<[WidgetAccent, string]>
              ).map(([ac, lbl]) => (
                <button
                  key={ac}
                  type="button"
                  onClick={() => setAccent(ac)}
                  className="rounded-lg px-2.5 py-1 font-medium cursor-pointer"
                  style={
                    accent === ac
                      ? { backgroundColor: 'var(--accent)', color: '#fff' }
                      : { backgroundColor: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }
                  }
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Widget-specific Feature Settings */}
        {widget.type === 'kpi_ribbon' && (
          <div className="rounded-xl p-3 space-y-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            <div className="font-semibold">KPI 指标卡片管理（增删、排序、改名）</div>
            <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
              {layout.features.cockpitKpis.map((kpi, idx) => (
                <div
                  key={kpi.key}
                  className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5"
                  style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                >
                  <input
                    type="text"
                    value={kpi.label}
                    onChange={(e) => renameKpiItem(kpi.key, e.target.value)}
                    className="h-7 flex-1 rounded px-2 text-xs outline-none"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  />
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveKpiItem(kpi.key, -1)}
                      className="rounded p-1 hover:bg-[var(--surface-hover)] disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === layout.features.cockpitKpis.length - 1}
                      onClick={() => moveKpiItem(kpi.key, 1)}
                      className="rounded p-1 hover:bg-[var(--surface-hover)] disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <Switch checked={kpi.enabled} onChange={() => toggleKpiItem(kpi.key)} label={kpi.label} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {widget.type === 'equity_curve' && (
          <div className="rounded-xl p-3 space-y-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            <div className="font-semibold">总资产曲线功能模块开关</div>
            <div className="flex items-center justify-between">
              <span>紧凑顶部总资产抬头（适合 8 列并排布局）</span>
              <Switch checked={compactHero} onChange={setCompactHero} />
            </div>
            <div className="flex items-center justify-between">
              <span>显示底部回撤 / 现金水位 / 月度归因副图</span>
              <Switch checked={showSubChart} onChange={setShowSubChart} />
            </div>
            <div className="flex items-center justify-between">
              <span>显示底部 6 维绩效归因卡片矩阵</span>
              <Switch checked={showAttribution} onChange={setShowAttribution} />
            </div>
          </div>
        )}

        {hasItemLimit && (
          <div className="rounded-xl p-3 flex items-center justify-between gap-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            <div>
              <div className="font-semibold">列表展示条数上限</div>
              <div style={{ color: 'var(--text-muted)' }}>控制组件内展示的项目数量（2 – 30）</div>
            </div>
            <input
              type="number"
              min={2}
              max={30}
              value={itemLimit}
              onChange={(e) => setItemLimit(Number(e.target.value))}
              className="num h-8 w-20 rounded-lg px-2.5 outline-none"
              style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
            />
          </div>
        )}

        {widget.type === 'custom_watchlist' && (
          <div className="rounded-xl p-3 space-y-1.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            <label className="block font-semibold">关注美股代码列表（逗号或空格分隔）</label>
            <input
              type="text"
              value={symbolsText}
              onChange={(e) => setSymbolsText(e.target.value)}
              placeholder="NVDA, AAPL, MSFT, VOO, QQQ"
              className="num uppercase h-9 w-full rounded-lg px-3 outline-none"
              style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
            />
          </div>
        )}

        {widget.type === 'custom_memo' && (
          <div className="rounded-xl p-3 space-y-1.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            <label className="block font-semibold">备忘录正文内容</label>
            <textarea
              rows={4}
              value={memoContent}
              onChange={(e) => setMemoContent(e.target.value)}
              className="w-full rounded-lg p-2.5 outline-none"
              style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
            />
          </div>
        )}

        {widget.type === 'custom_goal' && (
          <div className="rounded-xl p-3 space-y-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            <div className="font-semibold">目标追踪指标与金额</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>追踪指标</label>
                <select
                  value={goalMetric}
                  onChange={(e) => setGoalMetric(e.target.value as 'total_assets' | 'annual_dividend' | 'cash')}
                  className="h-9 w-full rounded-lg px-2.5 outline-none"
                  style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
                >
                  <option value="total_assets">含现金总净资产</option>
                  <option value="annual_dividend">预估年化现金股息</option>
                  <option value="cash">账户现金储备</option>
                </select>
              </div>
              <div>
                <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>目标金额 (USD)</label>
                <input
                  type="number"
                  min={1}
                  value={goalTarget}
                  onChange={(e) => setGoalTarget(Number(e.target.value))}
                  className="num h-9 w-full rounded-lg px-2.5 outline-none"
                  style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
                />
              </div>
            </div>
            <div>
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>目标备注</label>
              <input
                type="text"
                value={goalNote}
                onChange={(e) => setGoalNote(e.target.value)}
                placeholder="例如：2027 年组合里程碑"
                className="h-9 w-full rounded-lg px-2.5 outline-none"
                style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
              />
            </div>
          </div>
        )}

        {widget.type === 'custom_shortcuts' && (
          <div className="rounded-xl p-3 space-y-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            <div className="flex items-center justify-between">
              <span className="font-semibold">自定义快捷入口列表</span>
              <Button
                variant="secondary"
                size="xs"
                onClick={() =>
                  setShortcuts((prev) => [
                    ...prev,
                    { id: `lnk-${Date.now().toString(36)}`, label: '新快捷入口', target: '/research/AAPL', kind: 'route' },
                  ])
                }
              >
                <Plus className="h-3 w-3" /> 添加按钮
              </Button>
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {shortcuts.map((sc, i) => (
                <div key={sc.id} className="grid grid-cols-12 gap-1.5 items-center">
                  <input
                    type="text"
                    value={sc.label}
                    onChange={(e) =>
                      setShortcuts((prev) => prev.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)))
                    }
                    placeholder="按钮名称"
                    className="col-span-4 h-8 rounded-lg px-2 outline-none"
                    style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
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
                    className="col-span-3 h-8 rounded-lg px-1.5 outline-none"
                    style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                  >
                    <option value="route">站内路由</option>
                    <option value="external">外部链接</option>
                    <option value="action">系统动作</option>
                  </select>
                  <input
                    type="text"
                    value={sc.target}
                    onChange={(e) =>
                      setShortcuts((prev) => prev.map((x, idx) => (idx === i ? { ...x, target: e.target.value } : x)))
                    }
                    placeholder="/research/NVDA 或 action:sync"
                    className="col-span-4 h-8 rounded-lg px-2 num outline-none"
                    style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                  />
                  <button
                    type="button"
                    onClick={() => setShortcuts((prev) => prev.filter((_, idx) => idx !== i))}
                    className="col-span-1 flex justify-center p-1 cursor-pointer"
                    style={{ color: 'var(--status-danger)' }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              可用系统动作：<code>action:sync</code>（全量同步）、<code>action:trade</code>（打开下单）、
              <code>action:privacy</code>（隐私遮罩）、<code>action:theme</code>（切换主题）
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-between pt-2" style={{ borderTop: '1px solid var(--border)' }}>
          <Button
            variant="danger"
            size="xs"
            onClick={() => {
              removeWidget(editingWidget.page, widget.id);
              toast('已删除该组件', 'info');
            }}
          >
            <Trash2 className="h-3.5 w-3.5" /> 删除组件
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={closeWidgetEditor}>
              取消
            </Button>
            <Button variant="primary" size="sm" onClick={handleSave}>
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
    a.click();
    URL.revokeObjectURL(url);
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
      <div className="space-y-4 text-xs">
        <SegmentedControl<'sizing' | 'features' | 'backup'>
          size="xs"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'sizing', label: '全局尺寸与预设' },
            { value: 'features', label: '导航与顶部功能' },
            { value: 'backup', label: '配置导入 / 导出' },
          ]}
        />

        {tab === 'sizing' && (
          <div className="space-y-4">
            <div className="rounded-xl p-3.5 space-y-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-sm">界面信息密度</div>
                  <div style={{ color: 'var(--text-muted)' }}>调整全局卡片边距、栅格间距与表格行高</div>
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

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-sm">主画布最大宽度</div>
                  <div style={{ color: 'var(--text-muted)' }}>适配笔记本、超宽屏或多屏并排监控</div>
                </div>
                <SegmentedControl<CanvasWidthMode>
                  size="xs"
                  value={layout.appearance.canvasWidth}
                  onChange={(cw) => updateAppearance({ canvasWidth: cw })}
                  options={[
                    { value: 'standard', label: '标准 1380px' },
                    { value: 'wide', label: '宽屏 1680px' },
                    { value: 'full', label: '100% 全宽' },
                  ]}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-sm">全局字号比例</div>
                  <div style={{ color: 'var(--text-muted)' }}>等比微调工作台文字与数字尺寸</div>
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

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-sm">左侧导航栏宽度</div>
                  <div style={{ color: 'var(--text-muted)' }}>也可在桌面端直接拖拽侧边栏右边缘调整</div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={180}
                    max={280}
                    step={4}
                    value={layout.appearance.sidebarWidth}
                    onChange={(e) => updateAppearance({ sidebarWidth: Number(e.target.value) })}
                    className="w-32"
                  />
                  <span className="num font-semibold w-12 text-right">{layout.appearance.sidebarWidth}px</span>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-semibold flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 一键切换布局预设
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
                      className="rounded-xl p-3 text-left cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                        border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
                      }}
                    >
                      <div className="flex items-center justify-between font-bold">
                        <span>{pr.label}</span>
                        {active && <Badge tone="info">当前使用</Badge>}
                      </div>
                      <p className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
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
          <div className="space-y-4">
            <div className="rounded-xl p-3.5 space-y-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="font-semibold flex items-center gap-1.5">
                <LayoutGrid className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 左侧栏与移动底栏导航模块（开关 / 排序 / 改名）
              </div>
              <div className="space-y-1.5">
                {layout.features.navItems.map((nav, idx) => (
                  <div
                    key={nav.id}
                    className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2"
                    style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                  >
                    <input
                      type="text"
                      value={nav.label}
                      onChange={(e) => renameNavItem(nav.id, e.target.value)}
                      aria-label={`导航名称 ${nav.id}`}
                      className="h-7 flex-1 rounded px-2 text-xs font-medium outline-none"
                      style={{ backgroundColor: 'var(--surface-subtle)' }}
                    />
                    <span className="num text-[10px] hidden sm:inline" style={{ color: 'var(--text-muted)' }}>
                      {nav.to}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveNavItem(nav.id, -1)}
                        className="rounded p-1 hover:bg-[var(--surface-hover)] disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === layout.features.navItems.length - 1}
                        onClick={() => moveNavItem(nav.id, 1)}
                        className="rounded p-1 hover:bg-[var(--surface-hover)] disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <Switch checked={nav.enabled} onChange={() => toggleNavItem(nav.id)} label={nav.label} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl p-3.5 space-y-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="font-semibold flex items-center gap-1.5">
                <SlidersHorizontal className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 顶部脉冲条功能开关
              </div>
              <div className="flex items-center justify-between">
                <span>大盘实时指数脉冲条 (SPY / QQQ / VIX)</span>
                <Switch
                  checked={layout.features.topBar.showMarketIndices}
                  onChange={(v) => updateTopBar({ showMarketIndices: v })}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>全局券商账户范围切换器</span>
                <Switch
                  checked={layout.features.topBar.showAccountScope}
                  onChange={(v) => updateTopBar({ showAccountScope: v })}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>SSE 实时推送状态指示徽标</span>
                <Switch
                  checked={layout.features.topBar.showSseBadge}
                  onChange={(v) => updateTopBar({ showSseBadge: v })}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>顶部「下单」快捷按钮</span>
                <Switch
                  checked={layout.features.topBar.showQuickTrade}
                  onChange={(v) => updateTopBar({ showQuickTrade: v })}
                />
              </div>
            </div>
          </div>
        )}

        {tab === 'backup' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => void handleCopyExport()}>
                复制当前配置 JSON
              </Button>
              <Button variant="secondary" size="sm" onClick={handleDownloadExport}>
                <Download className="h-3.5 w-3.5" /> 下载配置文件
              </Button>
              <Button variant="danger" size="sm" onClick={() => void handleResetAll()}>
                <RotateCcw className="h-3.5 w-3.5" /> 全部恢复默认
              </Button>
            </div>

            <div className="space-y-1.5">
              <label className="block font-semibold">粘贴配置 JSON 以导入并覆盖当前布局</label>
              <textarea
                rows={6}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder='在此粘贴导出的 JSON 配置…'
                className="num w-full rounded-xl p-3 text-[11px] outline-none"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
              />
              <div className="flex justify-end">
                <Button variant="primary" size="sm" disabled={!importText.trim()} onClick={handleImport}>
                  <Upload className="h-3.5 w-3.5" /> 导入配置并生效
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
