import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GripVertical,
  LayoutGrid,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  getCatalogMeta,
  LAYOUT_PRESETS,
  useWorkspaceLayout,
  type CanvasWidthMode,
  type DensityMode,
  type PageKey,
  type WidgetAccent,
  type WidgetInstance,
  type WidgetSizePreset,
  type WidgetSpan,
} from '../../context/WorkspaceLayoutContext';
import { usePreferences } from '../../context/PreferencesContext';
import { Button, EmptyState } from '../ui/Primitives';
import { ErrorBoundary } from '../ui/ErrorBoundary';

const SPAN_CHOICES: WidgetSpan[] = [3, 4, 6, 8, 9, 12];
const ALL_SPANS: WidgetSpan[] = [3, 4, 5, 6, 7, 8, 9, 12];

const SIZE_CHOICES: Array<{ key: WidgetSizePreset; label: string }> = [
  { key: 'auto', label: '自动' },
  { key: 'sm', label: '小' },
  { key: 'md', label: '中' },
  { key: 'lg', label: '大' },
  { key: 'xl', label: '特大' },
];

export function resolveWidgetChartHeight(
  widget: WidgetInstance,
  defaults: { sm: number; md: number; lg: number; xl: number; auto: number }
): number {
  if (widget.customHeight && widget.customHeight >= 180) {
    return Math.max(180, widget.customHeight - 104);
  }
  return defaults[widget.size] ?? defaults.auto;
}

function getSpanClass(span: WidgetSpan): string {
  switch (span) {
    case 3:
      return 'col-span-12 sm:col-span-6 lg:col-span-3';
    case 4:
      return 'col-span-12 md:col-span-6 lg:col-span-4';
    case 5:
      return 'col-span-12 lg:col-span-5';
    case 6:
      return 'col-span-12 lg:col-span-6';
    case 7:
      return 'col-span-12 lg:col-span-7';
    case 8:
      return 'col-span-12 lg:col-span-8';
    case 9:
      return 'col-span-12 lg:col-span-9';
    case 12:
    default:
      return 'col-span-12';
  }
}

function getAccentStyle(accent?: WidgetAccent): React.CSSProperties | undefined {
  switch (accent) {
    case 'blue':
      return { borderTop: '3px solid var(--accent)' };
    case 'emerald':
      return { borderTop: '3px solid var(--status-success)' };
    case 'amber':
      return { borderTop: '3px solid var(--status-warning)' };
    case 'rose':
      return { borderTop: '3px solid var(--status-danger)' };
    default:
      return undefined;
  }
}

const PAGE_LABELS: Record<PageKey, string> = {
  cockpit: '驾驶舱',
  portfolio: '持仓组合',
  research: '个股投研',
  ledger: '账本与分红',
  radar: '市场雷达',
};

export const WorkspaceGrid: React.FC<{
  page: PageKey;
  renderWidget: (widget: WidgetInstance) => React.ReactNode;
  filterWidget?: (widget: WidgetInstance) => boolean;
  resolveWidgetSpan?: (widget: WidgetInstance) => WidgetSpan;
  headerSlot?: React.ReactNode;
}> = ({ page, renderWidget, filterWidget, resolveWidgetSpan, headerSlot }) => {
  const {
    layout,
    editMode,
    setEditMode,
    openCatalog,
    openFeatureManager,
    openWidgetEditor,
    removeWidget,
    updateWidget,
    reorderWidgets,
    moveWidget,
    duplicateWidget,
    applyPreset,
    resetPageLayout,
    updateAppearance,
  } = useWorkspaceLayout();
  const { toast } = usePreferences();

  const allWidgets = layout.pages[page] ?? [];
  const widgets = editMode || !filterWidget ? allWidgets : allWidgets.filter(filterWidget);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  return (
    <div className="space-y-3.5">
      {/* Studio Toolbar — Appears cleanly when Layout Edit Mode is ON */}
      {editMode && (
        <div
          data-testid="layout-studio-toolbar"
          className="sticky top-[52px] z-20 rounded-2xl p-3 sm:p-3.5 space-y-2.5 popover-surface"
          style={{ borderColor: 'var(--accent)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                布局与组件工作室 · {PAGE_LABELS[page]}
              </span>
              <span className="text-[11px] hidden sm:inline" style={{ color: 'var(--text-muted)' }}>
                拖拽组件排序 · 拉动右/下边缘调整宽高 · 点击齿轮修改组件与功能
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant="primary" size="xs" onClick={() => openCatalog(page)}>
                <Plus className="h-3.5 w-3.5" /> 添加组件
              </Button>
              <Button variant="secondary" size="xs" onClick={openFeatureManager}>
                <SlidersHorizontal className="h-3.5 w-3.5" /> 功能与导航
              </Button>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  resetPageLayout(page);
                  toast(`已恢复「${PAGE_LABELS[page]}」默认布局`, 'info');
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" /> 重置本页
              </Button>
              <Button variant="primary" size="xs" onClick={() => setEditMode(false)}>
                <Check className="h-3.5 w-3.5" /> 完成布局
              </Button>
            </div>
          </div>

          {/* Quick Presets, Density & Canvas Width Row */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 pt-2 text-[11px]"
            style={{ borderTop: '1px solid var(--border)' }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 font-medium" style={{ color: 'var(--text-muted)' }}>
                <Sparkles className="h-3 w-3" /> 预设:
              </span>
              {LAYOUT_PRESETS.map((pr) => {
                const active = layout.activePreset === pr.id;
                return (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => {
                      applyPreset(pr.id);
                      toast(`已切换至「${pr.label}」布局预设`, 'success');
                    }}
                    title={pr.desc}
                    className="rounded-lg px-2 py-1 font-medium cursor-pointer transition-colors"
                    style={
                      active
                        ? { backgroundColor: 'var(--accent)', color: '#fff' }
                        : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }
                    }
                  >
                    {pr.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 rounded-lg p-0.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <span className="px-1.5" style={{ color: 'var(--text-muted)' }}>密度</span>
                {(
                  [
                    ['compact', '紧凑'],
                    ['comfortable', '均衡'],
                    ['spacious', '宽松'],
                  ] as Array<[DensityMode, string]>
                ).map(([d, lbl]) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => updateAppearance({ density: d })}
                    className="rounded-md px-2 py-0.5 font-medium cursor-pointer"
                    style={
                      layout.appearance.density === d
                        ? { backgroundColor: 'var(--surface)', color: 'var(--text)' }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center gap-1 rounded-lg p-0.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <span className="px-1.5" style={{ color: 'var(--text-muted)' }}>画布</span>
                {(
                  [
                    ['standard', '标准'],
                    ['wide', '宽屏'],
                    ['full', '全宽'],
                  ] as Array<[CanvasWidthMode, string]>
                ).map(([cw, lbl]) => (
                  <button
                    key={cw}
                    type="button"
                    onClick={() => updateAppearance({ canvasWidth: cw })}
                    className="rounded-md px-2 py-0.5 font-medium cursor-pointer"
                    style={
                      layout.appearance.canvasWidth === cw
                        ? { backgroundColor: 'var(--surface)', color: 'var(--text)' }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {headerSlot}

      {widgets.length === 0 ? (
        <div className="card-surface p-6">
          <EmptyState
            icon={<LayoutGrid className="h-6 w-6" />}
            title={`「${PAGE_LABELS[page]}」当前没有已启用的组件`}
            description="你可以从组件库自由添加内置投研模块或自定义小组件，或一键恢复默认布局。"
            action={
              <>
                <Button variant="primary" size="sm" onClick={() => openCatalog(page)}>
                  <Plus className="h-3.5 w-3.5" /> 添加组件
                </Button>
                <Button variant="secondary" size="sm" onClick={() => resetPageLayout(page)}>
                  <RotateCcw className="h-3.5 w-3.5" /> 恢复默认布局
                </Button>
              </>
            }
          />
        </div>
      ) : (
        <div className="workspace-grid">
          {widgets.map((widget, idx) => {
            const effectiveSpan = !editMode && resolveWidgetSpan ? resolveWidgetSpan(widget) : widget.span;
            return (
              <WidgetFrame
                key={widget.id}
                page={page}
                widget={widget}
                effectiveSpan={effectiveSpan}
                index={idx}
                total={widgets.length}
                editMode={editMode}
                isDragging={dragId === widget.id}
                isDropTarget={overId === widget.id && dragId !== null && dragId !== widget.id}
                onDragStart={() => setDragId(widget.id)}
                onDragOver={() => {
                  if (dragId && dragId !== widget.id) setOverId(widget.id);
                }}
                onDragEnd={() => {
                  if (dragId && overId && dragId !== overId) {
                    reorderWidgets(page, dragId, overId);
                  }
                  setDragId(null);
                  setOverId(null);
                }}
                onMove={(dir) => moveWidget(page, widget.id, dir)}
                onEdit={() => openWidgetEditor(page, widget.id)}
                onDuplicate={() => {
                  duplicateWidget(page, widget.id);
                  toast('已复制组件副本', 'info');
                }}
                onRemove={() => {
                  removeWidget(page, widget.id);
                  toast('已移除组件（可随时在组件库重新添加）', 'info');
                }}
                onUpdate={(patch) => updateWidget(page, widget.id, patch)}
              >
                {renderWidget(widget)}
              </WidgetFrame>
            );
          })}
        </div>
      )}
    </div>
  );
};

const WidgetFrame: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
  effectiveSpan: WidgetSpan;
  index: number;
  total: number;
  editMode: boolean;
  isDragging: boolean;
  isDropTarget: boolean;
  onDragStart: () => void;
  onDragOver: () => void;
  onDragEnd: () => void;
  onMove: (dir: -1 | 1) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onUpdate: (patch: Partial<WidgetInstance>) => void;
  children: React.ReactNode;
}> = ({
  widget,
  effectiveSpan,
  index,
  total,
  editMode,
  isDragging,
  isDropTarget,
  onDragStart,
  onDragOver,
  onDragEnd,
  onMove,
  onEdit,
  onDuplicate,
  onRemove,
  onUpdate,
  children,
}) => {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [liveHeight, setLiveHeight] = useState<number | null>(null);
  const [liveSpan, setLiveSpan] = useState<WidgetSpan | null>(null);

  const meta = useMemo(() => getCatalogMeta(widget.type), [widget.type]);
  const displayName = widget.title || meta?.name || widget.type;
  const activeSpan = liveSpan ?? effectiveSpan;
  const activeHeight = liveHeight ?? widget.customHeight ?? null;

  // Vertical edge drag resize handler
  const startVerticalResize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = frameRef.current?.getBoundingClientRect().height || activeHeight || 320;
    let latestH = Math.round(startH);

    const onMoveEvt = (ev: PointerEvent) => {
      latestH = Math.max(180, Math.min(920, Math.round(startH + (ev.clientY - startY))));
      setLiveHeight(latestH);
    };
    const onUpEvt = () => {
      window.removeEventListener('pointermove', onMoveEvt);
      window.removeEventListener('pointerup', onUpEvt);
      setLiveHeight(null);
      onUpdate({ customHeight: latestH });
    };
    window.addEventListener('pointermove', onMoveEvt);
    window.addEventListener('pointerup', onUpEvt);
  };

  // Horizontal edge drag resize handler (snaps across 12-col spans)
  const startHorizontalResize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = frameRef.current;
    const parentW = el?.parentElement?.getBoundingClientRect().width || 1200;
    const colW = parentW / 12;
    const startX = e.clientX;
    const startSpan = widget.span;
    let latestSpan: WidgetSpan = startSpan;

    const onMoveEvt = (ev: PointerEvent) => {
      const deltaCols = Math.round((ev.clientX - startX) / Math.max(40, colW));
      const raw = startSpan + deltaCols;
      // Snap to nearest supported span
      let best: WidgetSpan = startSpan;
      let minDist = Infinity;
      for (const s of ALL_SPANS) {
        const d = Math.abs(s - raw);
        if (d < minDist) {
          minDist = d;
          best = s;
        }
      }
      latestSpan = best;
      setLiveSpan(best);
    };
    const onUpEvt = () => {
      window.removeEventListener('pointermove', onMoveEvt);
      window.removeEventListener('pointerup', onUpEvt);
      setLiveSpan(null);
      if (latestSpan !== widget.span) {
        onUpdate({ span: latestSpan });
      }
    };
    window.addEventListener('pointermove', onMoveEvt);
    window.addEventListener('pointerup', onUpEvt);
  };

  const accentStyle = getAccentStyle(widget.accent);

  return (
    <div
      ref={frameRef}
      data-widget-id={widget.id}
      data-widget-type={widget.type}
      draggable={editMode}
      onDragStart={(e) => {
        if (!editMode) return;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', widget.id);
        onDragStart();
      }}
      onDragOver={(e) => {
        if (!editMode) return;
        e.preventDefault();
        onDragOver();
      }}
      onDrop={(e) => {
        if (!editMode) return;
        e.preventDefault();
        onDragEnd();
      }}
      onDragEnd={onDragEnd}
      className={`workspace-widget-container relative min-w-0 flex flex-col transition-all ${getSpanClass(activeSpan)} ${
        editMode ? 'workspace-widget-editing' : ''
      } ${isDropTarget ? 'workspace-widget-drop-target' : ''} ${isDragging ? 'opacity-50 scale-[0.99]' : ''}`}
    >
      {/* Edit Mode Control Chrome */}
      {editMode && (
        <div
          className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px]"
          style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="cursor-grab active:cursor-grabbing p-0.5" title="拖拽移动顺序" style={{ color: 'var(--accent)' }}>
              <GripVertical className="h-3.5 w-3.5" />
            </span>
            <span className="font-semibold truncate max-w-[150px]">{displayName}</span>
            <span className="num text-[10px] rounded px-1 py-0.5" style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}>
              {activeSpan}/12列{activeHeight ? ` · ${activeHeight}px` : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {/* Reorder Left/Right */}
            <button
              type="button"
              disabled={index === 0}
              onClick={() => onMove(-1)}
              title="前移组件"
              className="rounded p-1 hover:bg-[var(--surface-hover)] disabled:opacity-30 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ArrowLeft className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={index === total - 1}
              onClick={() => onMove(1)}
              title="后移组件"
              className="rounded p-1 hover:bg-[var(--surface-hover)] disabled:opacity-30 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ArrowRight className="h-3 w-3" />
            </button>

            {/* Width Span Picker */}
            <div className="inline-flex rounded-md p-0.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              {SPAN_CHOICES.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => onUpdate({ span: sp })}
                  title={`宽度 ${sp}/12 列`}
                  className="num rounded px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer"
                  style={
                    activeSpan === sp
                      ? { backgroundColor: 'var(--accent)', color: '#fff' }
                      : { color: 'var(--text-muted)' }
                  }
                >
                  {sp}
                </button>
              ))}
            </div>

            {/* Height Preset Picker */}
            <div className="hidden sm:inline-flex rounded-md p-0.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              {SIZE_CHOICES.map((sz) => (
                <button
                  key={sz.key}
                  type="button"
                  onClick={() => onUpdate({ size: sz.key, customHeight: null })}
                  title={`尺寸 ${sz.label}`}
                  className="rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer"
                  style={
                    !widget.customHeight && widget.size === sz.key
                      ? { backgroundColor: 'var(--surface)', color: 'var(--text)' }
                      : { color: 'var(--text-muted)' }
                  }
                >
                  {sz.label}
                </button>
              ))}
            </div>

            {/* Edit / Configure Button */}
            <button
              type="button"
              onClick={onEdit}
              title="修改组件标题、尺寸与功能参数"
              className="rounded p-1 hover:bg-[var(--surface-hover)] cursor-pointer"
              style={{ color: 'var(--accent)' }}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>

            {/* Duplicate (if multi-allowed or custom) */}
            {meta?.allowMultiple && (
              <button
                type="button"
                onClick={onDuplicate}
                title="复制组件"
                className="rounded p-1 hover:bg-[var(--surface-hover)] cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            )}

            {/* Collapse */}
            <button
              type="button"
              onClick={() => onUpdate({ collapsed: !widget.collapsed })}
              title={widget.collapsed ? '展开组件' : '折叠组件'}
              className="rounded p-1 hover:bg-[var(--surface-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              {widget.collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
            </button>

            {/* Delete */}
            <button
              type="button"
              onClick={onRemove}
              title="删除此组件"
              className="rounded p-1 hover:bg-[var(--status-danger-soft)] cursor-pointer"
              style={{ color: 'var(--status-danger)' }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Collapsed Strip vs Full Widget Body */}
      {widget.collapsed ? (
        <div
          className="card-surface px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
          style={accentStyle}
        >
          <span className="font-semibold">{displayName}（已折叠）</span>
          <button
            type="button"
            onClick={() => onUpdate({ collapsed: false })}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer hover:bg-[var(--surface-hover)]"
            style={{ color: 'var(--accent)' }}
          >
            <ChevronDown className="h-3.5 w-3.5" /> 展开
          </button>
        </div>
      ) : (
        <div
          className={`flex-1 min-h-0 flex flex-col ${activeHeight ? 'overflow-hidden rounded-[14px]' : ''}`}
          style={{
            ...(activeHeight ? { height: `${activeHeight}px` } : undefined),
            ...(accentStyle ? { borderRadius: '14px', ...accentStyle } : undefined),
          }}
        >
          <ErrorBoundary compact title={displayName}>
            {children}
          </ErrorBoundary>
        </div>
      )}

      {/* Live Drag-to-Resize Handles (Edit Mode Only) */}
      {editMode && !widget.collapsed && (
        <>
          {/* Right Edge Horizontal Width Resize Handle */}
          <div
            onPointerDown={startHorizontalResize}
            title="左右拖拽调整组件列宽"
            className="hidden lg:flex absolute top-10 bottom-3 -right-1.5 w-3 items-center justify-center cursor-ew-resize group z-10"
          >
            <span
              className="h-10 w-1 rounded-full opacity-40 group-hover:opacity-100 transition-opacity"
              style={{ backgroundColor: 'var(--accent)' }}
            />
          </div>

          {/* Bottom Edge Vertical Height Resize Handle */}
          <div
            onPointerDown={startVerticalResize}
            onDoubleClick={() => onUpdate({ customHeight: null })}
            title="上下拖拽调整组件高度（双击恢复自动高度）"
            className="mt-0.5 flex h-2.5 w-full items-center justify-center cursor-ns-resize group"
          >
            <span
              className="h-1 w-14 rounded-full opacity-40 group-hover:opacity-100 transition-opacity"
              style={{ backgroundColor: 'var(--accent)' }}
            />
          </div>

          {(liveHeight !== null || liveSpan !== null) && (
            <div
              className="pointer-events-none absolute bottom-3 right-3 z-20 rounded-lg px-2 py-1 text-[11px] font-bold num text-white shadow"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {activeSpan}/12 列{activeHeight ? ` × ${activeHeight}px` : ''}
            </div>
          )}
        </>
      )}
    </div>
  );
};
