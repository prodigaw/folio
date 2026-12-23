import React, { useEffect, useRef, useState } from 'react';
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
  Trash2,
} from 'lucide-react';
import {
  clampWidgetSpan,
  getWidgetMinSpan,
  LAYOUT_PRESETS,
  useWorkspaceLayout,
  type CanvasWidthMode,
  type DensityMode,
  type PageKey,
  type WidgetAccent,
  type WidgetInstance,
  type WidgetSizePreset,
  type WidgetSpan,
  type WidgetType,
} from '../../context/WorkspaceLayoutContext';
import { usePreferencesActions } from '../../context/PreferencesContext';
import { Badge, Button, EmptyState, SegmentedControl } from '../ui/Primitives';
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

function getAccentColor(accent?: WidgetAccent): string | undefined {
  switch (accent) {
    case 'blue':
      return 'var(--accent)';
    case 'emerald':
      return 'var(--status-success)';
    case 'amber':
      return 'var(--status-warning)';
    case 'rose':
      return 'var(--status-danger)';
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
  getWidgetClassName?: (widget: WidgetInstance) => string | undefined;
  headerSlot?: React.ReactNode;
}> = ({ page, renderWidget, filterWidget, resolveWidgetSpan, getWidgetClassName, headerSlot }) => {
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
  const { toast } = usePreferencesActions();

  const allWidgets = layout.pages[page] ?? [];
  const widgets = editMode || !filterWidget ? allWidgets : allWidgets.filter(filterWidget);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const gridDropHandledRef = useRef(false);
  const [catalogNames, setCatalogNames] = useState<Partial<Record<WidgetType, string>> | null>(null);

  useEffect(() => {
    if (!editMode || catalogNames) return;
    let active = true;
    void import('../../context/workspaceLayoutCatalog')
      .then((mod) => {
        if (!active) return;
        const map: Partial<Record<WidgetType, string>> = {};
        for (const item of mod.WIDGET_CATALOG) {
          map[item.type] = item.name;
        }
        setCatalogNames(map);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [editMode, catalogNames]);

  return (
    <div className="space-y-4">
      {/* Studio Toolbar — Compact floating glass capsule */}
      {editMode && (
        <div
          data-testid="layout-studio-toolbar"
          className="anim-pop sticky top-[calc(var(--topbar-h)+var(--mobile-pulse-h)+env(safe-area-inset-top)+8px)] z-[25] rounded-2xl px-3.5 py-2.5 glass-dock"
          style={{
            borderColor: 'color-mix(in srgb, var(--accent) 45%, var(--border-strong))',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 overflow-x-auto no-scrollbar">
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 h-7 text-[11.5px] font-semibold shrink-0"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>{PAGE_LABELS[page]}编辑</span>
              </span>

              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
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
                      className="press rounded-full px-2.5 h-7 text-[11.5px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                      style={
                        active
                          ? { backgroundColor: 'var(--text)', color: 'var(--bg)' }
                          : {
                              backgroundColor: 'var(--surface-subtle)',
                              color: 'var(--text-secondary)',
                              boxShadow: 'inset 0 0 0 1px var(--border)',
                            }
                      }
                    >
                      {pr.label}
                    </button>
                  );
                })}
              </div>

              <div className="hidden xl:inline-flex items-center gap-1.5 pl-1 shrink-0" style={{ borderLeft: '1px solid var(--border)' }}>
                <SegmentedControl<DensityMode>
                  size="xs"
                  ariaLabel="界面信息密度"
                  value={layout.appearance.density}
                  onChange={(d) => updateAppearance({ density: d })}
                  options={[
                    { value: 'compact', label: '紧凑' },
                    { value: 'comfortable', label: '均衡' },
                    { value: 'spacious', label: '宽松' },
                  ]}
                />
                <SegmentedControl<CanvasWidthMode>
                  size="xs"
                  ariaLabel="画布最大宽度"
                  value={layout.appearance.canvasWidth}
                  onChange={(cw) => updateAppearance({ canvasWidth: cw })}
                  options={[
                    { value: 'standard', label: '标准' },
                    { value: 'wide', label: '宽屏' },
                    { value: 'full', label: '全宽' },
                  ]}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <Button variant="soft" size="xs" className="h-7 rounded-full px-2.5" onClick={() => openCatalog(page)}>
                <Plus className="h-3.5 w-3.5" /> 添加组件
              </Button>
              <Button variant="secondary" size="xs" className="h-7 rounded-full px-2.5" onClick={openFeatureManager}>
                <SlidersHorizontal className="h-3.5 w-3.5" /> 功能与导航
              </Button>
              <Button
                variant="ghost"
                size="xs"
                className="h-7 rounded-full px-2"
                onClick={() => {
                  resetPageLayout(page);
                  toast(`已恢复「${PAGE_LABELS[page]}」默认布局`, 'info');
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" /> 重置
              </Button>
              <Button variant="primary" size="xs" className="h-7 rounded-full px-3" onClick={() => setEditMode(false)}>
                <Check className="h-3.5 w-3.5" /> 完成
              </Button>
            </div>
          </div>
        </div>
      )}

      {headerSlot}

      {allWidgets.length === 0 ? (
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
      ) : widgets.length === 0 ? null : (
        <div className="workspace-grid">
          {widgets.map((widget, idx) => {
            const rawEffectiveSpan = !editMode
              ? widgets.length === 1
                ? 12
                : resolveWidgetSpan
                ? resolveWidgetSpan(widget)
                : widget.span
              : widget.span;
            const effectiveSpan = clampWidgetSpan(widget.type, rawEffectiveSpan);
            const extraClass = !editMode && getWidgetClassName ? getWidgetClassName(widget) : undefined;
            return (
              <WidgetFrame
                key={widget.id}
                page={page}
                widget={widget}
                catalogName={catalogNames?.[widget.type]}
                effectiveSpan={effectiveSpan}
                extraClass={extraClass}
                index={idx}
                total={widgets.length}
                editMode={editMode}
                isDragging={dragId === widget.id}
                isDropTarget={overId === widget.id && dragId !== null && dragId !== widget.id}
                onDragStart={() => {
                  gridDropHandledRef.current = false;
                  setDragId(widget.id);
                }}
                onDragOver={() => {
                  if (dragId && dragId !== widget.id) setOverId(widget.id);
                }}
                onDropCommit={() => {
                  gridDropHandledRef.current = true;
                  if (dragId && overId && dragId !== overId) {
                    reorderWidgets(page, dragId, overId);
                  }
                  setDragId(null);
                  setOverId(null);
                }}
                onDragEnd={(cancelled) => {
                  if (gridDropHandledRef.current) {
                    gridDropHandledRef.current = false;
                    return;
                  }
                  if (!cancelled && dragId && overId && dragId !== overId) {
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
  catalogName?: string;
  effectiveSpan: WidgetSpan;
  extraClass?: string;
  index: number;
  total: number;
  editMode: boolean;
  isDragging: boolean;
  isDropTarget: boolean;
  onDragStart: () => void;
  onDragOver: () => void;
  onDropCommit: () => void;
  onDragEnd: (cancelled: boolean) => void;
  onMove: (dir: -1 | 1) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onUpdate: (patch: Partial<WidgetInstance>) => void;
  children: React.ReactNode;
}> = ({
  widget,
  catalogName,
  effectiveSpan,
  extraClass,
  index,
  total,
  editMode,
  isDragging,
  isDropTarget,
  onDragStart,
  onDragOver,
  onDropCommit,
  onDragEnd,
  onMove,
  onEdit,
  onDuplicate,
  onRemove,
  onUpdate,
  children,
}) => {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const cleanupResizeRef = useRef<(() => void) | null>(null);
  const [liveHeight, setLiveHeight] = useState<number | null>(null);
  const [liveSpan, setLiveSpan] = useState<WidgetSpan | null>(null);

  useEffect(() => {
    return () => {
      cleanupResizeRef.current?.();
      cleanupResizeRef.current = null;
    };
  }, []);

  const displayName = widget.title || catalogName || widget.type;
  const minSpan = getWidgetMinSpan(widget.type);
  const allowedSpanChoices = SPAN_CHOICES.filter((sp) => sp >= minSpan);
  const activeSpan = clampWidgetSpan(widget.type, liveSpan ?? effectiveSpan);
  const activeHeight = liveHeight ?? widget.customHeight ?? null;

  // Vertical edge drag resize handler
  const startVerticalResize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    cleanupResizeRef.current?.();
    const startY = e.clientY;
    const startH = frameRef.current?.getBoundingClientRect().height || activeHeight || 320;
    let latestH = Math.round(startH);

    const onMoveEvt = (ev: PointerEvent) => {
      latestH = Math.max(180, Math.min(920, Math.round(startH + (ev.clientY - startY))));
      setLiveHeight(latestH);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMoveEvt);
      window.removeEventListener('pointerup', onUpEvt);
      window.removeEventListener('pointercancel', onUpEvt);
      cleanupResizeRef.current = null;
    };
    const onUpEvt = () => {
      cleanup();
      setLiveHeight(null);
      onUpdate({ customHeight: latestH });
    };
    cleanupResizeRef.current = cleanup;
    window.addEventListener('pointermove', onMoveEvt);
    window.addEventListener('pointerup', onUpEvt);
    window.addEventListener('pointercancel', onUpEvt);
  };

  // Horizontal edge drag resize handler (snaps across 12-col spans)
  const startHorizontalResize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    cleanupResizeRef.current?.();
    const el = frameRef.current;
    const parentW = el?.parentElement?.getBoundingClientRect().width || 1200;
    const colW = parentW / 12;
    const startX = e.clientX;
    const startSpan = widget.span;
    let latestSpan: WidgetSpan = startSpan;

    const onMoveEvt = (ev: PointerEvent) => {
      const deltaCols = Math.round((ev.clientX - startX) / Math.max(40, colW));
      const raw = Math.max(minSpan, startSpan + deltaCols);
      let best: WidgetSpan = Math.max(minSpan, startSpan) as WidgetSpan;
      let minDist = Infinity;
      for (const s of ALL_SPANS) {
        if (s < minSpan) continue;
        const d = Math.abs(s - raw);
        if (d < minDist) {
          minDist = d;
          best = s;
        }
      }
      latestSpan = best;
      setLiveSpan(best);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMoveEvt);
      window.removeEventListener('pointerup', onUpEvt);
      window.removeEventListener('pointercancel', onUpEvt);
      cleanupResizeRef.current = null;
    };
    const onUpEvt = () => {
      cleanup();
      setLiveSpan(null);
      if (latestSpan !== widget.span) {
        onUpdate({ span: latestSpan });
      }
    };
    cleanupResizeRef.current = cleanup;
    window.addEventListener('pointermove', onMoveEvt);
    window.addEventListener('pointerup', onUpEvt);
    window.addEventListener('pointercancel', onUpEvt);
  };

  const accentColor = getAccentColor(widget.accent);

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
        onDropCommit();
      }}
      onDragEnd={(e) => {
        onDragEnd(e.dataTransfer?.dropEffect === 'none');
      }}
      className={`workspace-widget-container relative min-w-0 flex flex-col transition-all ${getSpanClass(activeSpan)} ${
        editMode ? 'workspace-widget-editing p-1.5' : ''
      } ${isDropTarget ? 'workspace-widget-drop-target' : ''} ${isDragging ? 'opacity-50 scale-[0.99]' : ''} ${extraClass ?? ''}`}
    >
      {/* Edit Mode Slim Floating Control Chrome */}
      {editMode && (
        <div
          className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 rounded-xl px-2.5 py-1 text-xs"
          style={{
            backgroundColor: 'var(--surface-raised)',
            boxShadow: 'inset 0 0 0 1px var(--border-strong)',
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="inline-flex h-6 w-6 items-center justify-center rounded-md cursor-grab active:cursor-grabbing"
              title="拖拽移动顺序"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <GripVertical className="h-3.5 w-3.5" />
            </span>
            <span className="font-semibold text-[12px] truncate max-w-[140px] sm:max-w-[190px]">{displayName}</span>
            <span className="num text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              {activeSpan}/12{activeHeight ? ` · ${activeHeight}px` : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1 max-w-full">
            {/* Reorder Left/Right */}
            <div
              className="inline-flex items-center rounded-full p-0.5"
              style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <button
                type="button"
                disabled={index === 0}
                onClick={() => onMove(-1)}
                title="前移组件"
                aria-label="前移组件"
                className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-[var(--surface-hover)] disabled:opacity-30 cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <ArrowLeft className="h-3 w-3" />
              </button>
              <button
                type="button"
                disabled={index === total - 1}
                onClick={() => onMove(1)}
                title="后移组件"
                aria-label="后移组件"
                className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-[var(--surface-hover)] disabled:opacity-30 cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>

            {/* Width Span Picker (Desktop & Tablet, hides spans below widget minSpan) */}
            {allowedSpanChoices.length > 1 && (
              <div
                className="hidden sm:inline-flex items-center rounded-full p-0.5 gap-0.5"
                style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                {allowedSpanChoices.map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => onUpdate({ span: sp })}
                    title={`宽度 ${sp}/12 列`}
                    className="num rounded-full px-1.5 h-5 text-[10.5px] font-semibold cursor-pointer transition-colors"
                    style={
                      activeSpan === sp
                        ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    {sp}
                  </button>
                ))}
              </div>
            )}

            {/* Height Preset Picker */}
            <div
              className="hidden xl:inline-flex items-center rounded-full p-0.5 gap-0.5"
              style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              {SIZE_CHOICES.map((sz) => {
                const active = !widget.customHeight && widget.size === sz.key;
                return (
                  <button
                    key={sz.key}
                    type="button"
                    onClick={() => onUpdate({ size: sz.key, customHeight: null })}
                    title={`尺寸 ${sz.label}`}
                    className="rounded-full px-1.5 h-5 text-[10.5px] font-semibold cursor-pointer transition-colors"
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--surface-raised)',
                            color: 'var(--text)',
                            boxShadow: 'inset 0 0 0 1px var(--border-strong)',
                          }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    {sz.label}
                  </button>
                );
              })}
            </div>

            {/* Compact Widget Action Buttons */}
            <button
              type="button"
              onClick={onEdit}
              title="修改组件标题、尺寸与功能参数"
              aria-label="修改组件标题、尺寸与功能参数"
              className="press inline-flex h-6 w-6 items-center justify-center rounded-lg hover:brightness-110 cursor-pointer"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <SlidersHorizontal className="h-3 w-3" />
            </button>

            {widget.type.startsWith('custom_') && (
              <button
                type="button"
                onClick={onDuplicate}
                title="复制组件"
                aria-label="复制组件"
                className="press inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] cursor-pointer"
              >
                <Copy className="h-3 w-3" />
              </button>
            )}

            <button
              type="button"
              onClick={() => onUpdate({ collapsed: !widget.collapsed })}
              title={widget.collapsed ? '展开组件' : '折叠组件'}
              aria-label={widget.collapsed ? '展开组件' : '折叠组件'}
              className="press inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] cursor-pointer"
            >
              {widget.collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={onRemove}
              title="删除此组件"
              aria-label="删除此组件"
              className="press inline-flex h-6 w-6 items-center justify-center rounded-lg hover:bg-[var(--status-danger-soft)] cursor-pointer"
              style={{ color: 'var(--status-danger)' }}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {widget.collapsed ? (
        <div
          className="card-surface relative overflow-hidden px-4 py-3 flex items-center justify-between gap-3 text-[13px]"
        >
          {accentColor && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 inset-x-0 z-10 h-[3px]"
              style={{ backgroundColor: accentColor }}
            />
          )}
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold truncate">{displayName}</span>
            <Badge tone="neutral">已折叠</Badge>
          </div>
          <Button variant="soft" size="xs" onClick={() => onUpdate({ collapsed: false })}>
            <ChevronDown className="h-3.5 w-3.5" /> 展开
          </Button>
        </div>
      ) : (
        <div
          className={`relative flex-1 min-h-0 flex flex-col ${
            activeHeight || accentColor ? 'overflow-hidden rounded-[var(--radius-card)]' : ''
          }`}
          style={activeHeight ? { height: `${activeHeight}px` } : undefined}
        >
          {accentColor && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 inset-x-0 z-10 h-[3px] rounded-t-[var(--radius-card)]"
              style={{ backgroundColor: accentColor }}
            />
          )}
          <ErrorBoundary compact title={displayName}>
            {children}
          </ErrorBoundary>
        </div>
      )}

      {/* Live Drag-to-Resize Handles (Edit Mode Only — mouse/touch + keyboard accessible) */}
      {editMode && !widget.collapsed && (
        <>
          {minSpan < 12 && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={`调整 ${displayName} 列宽（当前 ${activeSpan}/12 列）`}
              aria-valuemin={minSpan}
              aria-valuemax={12}
              aria-valuenow={activeSpan}
              tabIndex={0}
              onPointerDown={startHorizontalResize}
              onKeyDown={(e) => {
                const validSpans = ALL_SPANS.filter((s) => s >= minSpan);
                const curIdx = Math.max(0, validSpans.indexOf(activeSpan));
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  const next = validSpans[Math.min(validSpans.length - 1, curIdx + 1)];
                  if (next !== widget.span) onUpdate({ span: next });
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const prev = validSpans[Math.max(0, curIdx - 1)];
                  if (prev !== widget.span) onUpdate({ span: prev });
                }
              }}
              title="左右拖拽或按方向键调整组件列宽"
              className="hidden lg:flex absolute top-14 bottom-4 -right-2 w-4 items-center justify-center cursor-ew-resize group z-10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded"
            >
              <span
                className="h-12 w-1.5 rounded-full opacity-45 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"
                style={{ backgroundColor: 'var(--accent)' }}
              />
            </div>
          )}

          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={`调整 ${displayName} 高度（双击或按 Home 恢复自动高度）`}
            aria-valuemin={180}
            aria-valuemax={960}
            aria-valuenow={activeHeight ?? 0}
            tabIndex={0}
            onPointerDown={startVerticalResize}
            onDoubleClick={() => onUpdate({ customHeight: null })}
            onKeyDown={(e) => {
              const curH = activeHeight ?? Math.round(frameRef.current?.getBoundingClientRect().height || 320);
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                onUpdate({ customHeight: Math.min(960, Math.round((curH + 32) / 8) * 8) });
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                onUpdate({ customHeight: Math.max(180, Math.round((curH - 32) / 8) * 8) });
              } else if (e.key === 'Home' || e.key === 'Backspace' || e.key === 'Delete') {
                e.preventDefault();
                onUpdate({ customHeight: null });
              }
            }}
            title="上下拖拽或按方向键调整组件高度（双击恢复自动高度）"
            className="mt-1 flex h-3.5 w-full items-center justify-center cursor-ns-resize group focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded"
          >
            <span
              className="h-1.5 w-16 rounded-full opacity-45 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"
              style={{ backgroundColor: 'var(--accent)' }}
            />
          </div>

          {(liveHeight !== null || liveSpan !== null) && (
            <div
              className="pointer-events-none absolute bottom-4 right-4 z-20 rounded-full px-3 py-1 text-xs font-bold num shadow-lg"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              {activeSpan}/12 列{activeHeight ? ` × ${activeHeight}px` : ''}
            </div>
          )}
        </>
      )}
    </div>
  );
};
