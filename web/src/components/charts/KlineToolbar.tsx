import React from 'react';
import {
  Calendar,
  ChevronDown,
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  Pencil,
  Ruler,
  SlidersHorizontal,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { KlineCompareSymbol, KlineRange, KlineScaleType } from '../../context/PreferencesContext';
import { ALL_MINUTE_OPTIONS, DRAWING_TOOLS, KLINE_PERIOD_BUTTONS } from './klineUtils';

  const chipStyle = (active: boolean): React.CSSProperties =>
    active
      ? {
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent)',
          boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 38%, transparent)',
        }
      : {
          backgroundColor: 'var(--surface-subtle)',
          color: 'var(--text-secondary)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        };

export interface KlineToolbarProps {
  title?: string;
  subtitle?: string;
  klineRange: KlineRange;
  setKlineRange: (range: KlineRange) => void;
  activeExtraMinute?: { value: KlineRange; label: string };
  minuteMenuOpen: boolean;
  setMinuteMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isIntraday: boolean;
  extendedHours?: boolean;
  onToggleExtendedHours?: () => void;
  effectiveScale: KlineScaleType;
  scaleLabel: string;
  handleCycleScale: () => void;
  activeCompareSymbol: KlineCompareSymbol | '';
  setKlineCompare: (sym: KlineCompareSymbol) => void;
  drawBarOpen: boolean;
  setDrawBarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  activeDrawTool: string | null;
  drawingCount: number;
  drawingsHidden: boolean;
  setDrawingsHidden: React.Dispatch<React.SetStateAction<boolean>>;
  handleStartDrawing: (toolId: string) => void;
  handleUndoDrawing: () => void;
  handleClearDrawings: () => void;
  activeIndicatorCount: number;
  setIndicatorModalOpen: (open: boolean) => void;
  isFullscreen: boolean;
  setIsFullscreen: React.Dispatch<React.SetStateAction<boolean>>;
}

export const KlineToolbar: React.FC<KlineToolbarProps> = ({
  title,
  subtitle,
  klineRange,
  setKlineRange,
  activeExtraMinute,
  minuteMenuOpen,
  setMinuteMenuOpen,
  isIntraday,
  extendedHours,
  onToggleExtendedHours,
  effectiveScale,
  scaleLabel,
  handleCycleScale,
  activeCompareSymbol,
  setKlineCompare,
  drawBarOpen,
  setDrawBarOpen,
  activeDrawTool,
  drawingCount,
  drawingsHidden,
  setDrawingsHidden,
  handleStartDrawing,
  handleUndoDrawing,
  handleClearDrawings,
  activeIndicatorCount,
  setIndicatorModalOpen,
  isFullscreen,
  setIsFullscreen,
}) => (
  <>
      {title && (
        <div data-testid="kline-header-row" className="flex items-center justify-between gap-2 pb-0.5">
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold tracking-tight leading-snug truncate">{title}</h2>
            {subtitle && (
              <p className="text-[11.5px] mt-0.5 leading-snug line-clamp-1" style={{ color: 'var(--text-muted)' }}>
                {subtitle}
              </p>
            )}
          </div>
          {/* Mobile-only header actions: Draw (icon only) on left, Indicator (icon + 指标) on far right */}
          <div className="md:hidden flex items-center gap-1.5 shrink-0 num text-xs">
            <button
              type="button"
              onClick={() =>
                setDrawBarOpen((v) => {
                  const next = !v;
                  if (next) setMinuteMenuOpen(false);
                  return next;
                })
              }
              data-testid="kline-mobile-draw-toggle-btn"
              title="画线"
              aria-label="画线"
              aria-pressed={drawBarOpen}
              style={chipStyle(drawBarOpen || Boolean(activeDrawTool) || drawingCount > 0)}
              className="press shrink-0 inline-flex items-center justify-center h-7 w-7 rounded-full cursor-pointer"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setIndicatorModalOpen(true)}
              data-testid="kline-mobile-indicator-manager-btn"
              title="指标管理"
              aria-label="指标管理"
              style={chipStyle(activeIndicatorCount > 0)}
              className="press shrink-0 inline-flex items-center gap-1 h-7 rounded-full px-2.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>指标</span>
            </button>
          </div>
        </div>
      )}

      {/* Unified Compact Top Toolbar: 分时/日/周/月/季/年/5分 + 分钟展开 + 对数/画线/指标/全屏 */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5"
        style={{
          backgroundColor: 'var(--surface-subtle)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
          <span
            className="inline-flex items-center gap-1 text-[11px] font-semibold shrink-0 pr-0.5"
            style={{ color: 'var(--text-muted)' }}
          >
            <Calendar className="h-3.5 w-3.5" />
            周期
          </span>
          {KLINE_PERIOD_BUTTONS.map((p) => {
            const active = klineRange === p.value;
            return (
              <button
                key={p.value}
                type="button"
                onClick={() => {
                  setMinuteMenuOpen(false);
                  setKlineRange(p.value);
                }}
                style={
                  active
                    ? {
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }
                    : {
                        color: 'var(--text-secondary)',
                      }
                }
                className="press shrink-0 h-6 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              >
                {p.label}
              </button>
            );
          })}

          {/* Responsive Minute Panel Trigger (opens dedicated full-width bar below, never clipped on mobile) */}
          <button
            type="button"
            data-testid="kline-more-minutes-btn"
            aria-expanded={minuteMenuOpen}
            onClick={() => {
              setMinuteMenuOpen((v) => {
                const next = !v;
                if (next) setDrawBarOpen(false);
                return next;
              });
            }}
            style={
              activeExtraMinute || minuteMenuOpen
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                : { color: 'var(--text-secondary)' }
            }
            className="press shrink-0 inline-flex items-center gap-0.5 h-6 rounded-full px-2 text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
          >
            <span>{activeExtraMinute ? activeExtraMinute.label : '分钟'}</span>
            <ChevronDown
              className={`h-3 w-3 transition-transform ${minuteMenuOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {isIntraday && onToggleExtendedHours && (
            <button
              type="button"
              data-testid="kline-extended-hours-btn"
              onClick={onToggleExtendedHours}
              title="切换盘前、盘后与夜盘（24小时）分时/分钟 K 线"
              style={chipStyle(Boolean(extendedHours))}
              className="press shrink-0 inline-flex items-center h-6 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
            >
              {extendedHours ? '盘前/夜盘' : '仅盘中'}
            </button>
          )}
        </div>

        <div className={`${title ? 'hidden md:flex' : 'flex'} flex-wrap items-center gap-1.5 num text-xs`}>
          {/* Quick Scale Toggle (线性 / 对数 / %) */}
          <button
            type="button"
            data-testid="kline-scale-toggle-btn"
            onClick={handleCycleScale}
            title="切换 Y 轴坐标（线性 / 对数 / 百分比）"
            style={chipStyle(effectiveScale !== 'normal')}
            className="press shrink-0 inline-flex items-center h-7 rounded-full px-2.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer"
          >
            {scaleLabel}
          </button>

          {/* Active Compare Badge (click to clear) */}
          {activeCompareSymbol && (
            <button
              type="button"
              onClick={() => setKlineCompare('')}
              title="点击取消叠加对比"
              style={chipStyle(true)}
              className="press shrink-0 inline-flex items-center gap-1 h-7 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
            >
              <span>对比 {activeCompareSymbol} ×</span>
            </button>
          )}

          {/* Collapsible Drawing Tool Drawer Toggle */}
          <button
            type="button"
            onClick={() =>
              setDrawBarOpen((v) => {
                const next = !v;
                if (next) setMinuteMenuOpen(false);
                return next;
              })
            }
            data-testid="kline-draw-toggle-btn"
            style={chipStyle(drawBarOpen || Boolean(activeDrawTool) || drawingCount > 0)}
            className="press shrink-0 inline-flex items-center gap-1 h-7 rounded-full px-2.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer"
          >
            <Pencil className="h-3 w-3" />
            <span>画线</span>
            {drawingCount > 0 && (
              <span
                className="num inline-flex items-center justify-center rounded-full px-1.5 text-[10px] font-bold leading-[15px]"
                style={{ backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent)' }}
              >
                {drawingCount}
              </span>
            )}
          </button>

          {/* Dedicated Indicator & Cost-Line Manager Trigger */}
          <button
            type="button"
            onClick={() => setIndicatorModalOpen(true)}
            data-testid="kline-indicator-manager-btn"
            style={chipStyle(activeIndicatorCount > 0)}
            className="press shrink-0 inline-flex items-center gap-1.5 h-7 rounded-full px-2.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer"
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>指标管理</span>
            <span
              className="num inline-flex items-center justify-center rounded-full px-1.5 text-[10px] font-bold leading-[15px]"
              style={{
                backgroundColor:
                  activeIndicatorCount > 0
                    ? 'color-mix(in srgb, var(--accent) 22%, transparent)'
                    : 'var(--surface-hover)',
              }}
            >
              {activeIndicatorCount}
            </span>
          </button>

          {/* Fullscreen Toggle */}
          <button
            type="button"
            data-testid="kline-fullscreen-btn"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏看盘'}
            aria-label={isFullscreen ? '退出全屏' : '全屏看盘'}
            style={chipStyle(isFullscreen)}
            className="press shrink-0 inline-flex items-center justify-center h-7 w-7 rounded-full cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Responsive Full-Width Minute Selector Strip (cleanly adapted for mobile touch & desktop, zero overflow clipping) */}
      {minuteMenuOpen && (
        <div
          data-testid="kline-minute-dropdown"
          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-xl px-2.5 py-2 anim-fade"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <div className="grid grid-cols-5 sm:flex sm:flex-wrap items-center gap-1.5">
            {ALL_MINUTE_OPTIONS.map((opt) => {
              const active = klineRange === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setKlineRange(opt.value);
                    setMinuteMenuOpen(false);
                  }}
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent)',
                          boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent)',
                        }
                      : {
                          backgroundColor: 'var(--surface-raised)',
                          color: 'var(--text-secondary)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }
                  }
                  className="press h-8 sm:h-6 rounded-lg sm:rounded-full px-2 sm:px-3 text-xs sm:text-[11px] font-semibold whitespace-nowrap cursor-pointer text-center hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {onToggleExtendedHours && (
            <button
              type="button"
              onClick={onToggleExtendedHours}
              style={chipStyle(Boolean(extendedHours))}
              className="press self-end sm:self-auto shrink-0 inline-flex items-center h-6 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
            >
              盘前/盘后/夜盘：{extendedHours ? '已开启' : '关闭'}
            </button>
          )}
        </div>
      )}

      {/* Expandable Pro Drawing Tool Strip (with Measure Ruler, Undo, Hide/Show, Clear & Persistence) */}
      {drawBarOpen && (
        <div
          data-testid="kline-draw-toolbar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 anim-fade"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <div className="flex flex-wrap items-center gap-1">
            {DRAWING_TOOLS.map((tool) => {
              const active = activeDrawTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => handleStartDrawing(tool.id)}
                  style={
                    active
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : { color: 'var(--text-secondary)' }
                  }
                  className="press inline-flex items-center gap-1 h-6 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                >
                  {tool.isMeasure && <Ruler className="h-3 w-3" />}
                  {tool.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {activeDrawTool && (
              <span style={{ color: 'var(--accent)' }}>点击选点绘制 (Esc 取消)</span>
            )}
            <button
              type="button"
              disabled={drawingCount === 0}
              onClick={handleUndoDrawing}
              title="撤销上一条画线"
              className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40 disabled:cursor-default"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Undo2 className="h-3 w-3" />
              撤销
            </button>
            <button
              type="button"
              disabled={drawingCount === 0}
              onClick={() => setDrawingsHidden((v) => !v)}
              title={drawingsHidden ? '显示全部画线' : '暂时隐藏画线'}
              className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40 disabled:cursor-default"
              style={{ color: drawingsHidden ? 'var(--accent)' : 'var(--text-secondary)' }}
            >
              {drawingsHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
              {drawingsHidden ? '显示' : '隐藏'}
            </button>
            <button
              type="button"
              disabled={drawingCount === 0}
              onClick={handleClearDrawings}
              className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40 disabled:cursor-default"
              style={{ color: 'var(--status-danger)' }}
            >
              <Trash2 className="h-3 w-3" />
              清空画线
            </button>
          </div>
        </div>
      )}
  </>
);
