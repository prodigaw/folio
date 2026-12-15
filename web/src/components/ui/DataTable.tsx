import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, Columns3, RotateCcw } from 'lucide-react';
import { createPortal } from 'react-dom';
import { isTopOverlayToken, popOverlayToken, pushOverlayToken } from './primitives/overlayCore';

export interface DataTableColumnOption<K extends string = string> {
  key: K;
  label: string;
  locked?: boolean;
}

/**
 * Persists user-selected visible table columns in localStorage while safely reconciling schema updates.
 */
export function usePersistedColumns<K extends string>(
  storageKey: string,
  defaultVisible: K[],
  allKeys: K[]
): [Record<K, boolean>, (key: K) => void, () => void, boolean] {
  const buildMap = useCallback(
    (visibleList: K[]): Record<K, boolean> => {
      const set = new Set(visibleList);
      const out = {} as Record<K, boolean>;
      for (const k of allKeys) {
        out[k] = set.has(k);
      }
      return out;
    },
    [allKeys]
  );

  const [visibleMap, setVisibleMap] = useState<Record<K, boolean>>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          const valid = parsed.filter((x): x is K => typeof x === 'string' && allKeys.includes(x as K));
          if (valid.length > 0) return buildMap(valid);
        }
      }
    } catch {
      // ignore storage errors
    }
    return buildMap(defaultVisible);
  });

  const persist = useCallback(
    (next: Record<K, boolean>) => {
      try {
        const list = allKeys.filter((k) => next[k]);
        localStorage.setItem(storageKey, JSON.stringify(list));
      } catch {
        // ignore storage quota errors
      }
    },
    [allKeys, storageKey]
  );

  const toggle = useCallback(
    (key: K) => {
      setVisibleMap((prev) => ({ ...prev, [key]: !prev[key] }));
    },
    []
  );

  const hydratedRef = useRef(false);
  useEffect(() => {
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      return;
    }
    persist(visibleMap);
  }, [visibleMap, persist]);

  const reset = useCallback(() => {
    const def = buildMap(defaultVisible);
    setVisibleMap(def);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
  }, [buildMap, defaultVisible, storageKey]);

  const isCustomized = allKeys.some((k) => visibleMap[k] !== defaultVisible.includes(k));

  return [visibleMap, toggle, reset, isCustomized];
}

/**
 * Meridian horizontal-scroll table container with automatic sticky-column scroll shadow
 * and optional keyboard shortcut legend bar.
 */
export const DataTableContainer: React.FC<{
  children: React.ReactNode;
  maxHeightClass?: string;
  keyboardHint?: boolean;
  canTrade?: boolean;
  className?: string;
}> = ({ children, maxHeightClass = '', keyboardHint = false, canTrade = false, className = '' }) => {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [scrolledX, setScrolledX] = useState(false);

  const handleScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const next = el.scrollLeft > 4;
    setScrolledX((prev) => (prev === next ? prev : next));
  }, []);

  return (
    <div className={className}>
      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        data-scrolled-x={scrolledX ? 'true' : 'false'}
        className={`overflow-x-auto ${maxHeightClass}`}
      >
        {children}
      </div>
      {keyboardHint && (
        <div
          className="hidden md:flex items-center justify-between gap-3 pt-2.5 mt-1 text-[11px]"
          style={{ borderTop: '1px solid var(--border)', color: 'var(--text-muted)' }}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <kbd className="kbd">J</kbd>/<kbd className="kbd">K</kbd> 切换行
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="kbd">Space</kbd> 速览抽屉
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="kbd">Enter</kbd> 深度投研
            </span>
            {canTrade && (
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd">B</kbd>/<kbd className="kbd">S</kbd> 快捷买入/卖出
              </span>
            )}
          </div>
          <span className="text-[10.5px]" style={{ color: 'var(--text-faint)' }}>
            双击任意行直达投研
          </span>
        </div>
      )}
    </div>
  );
};

/**
 * Compact Meridian popover for toggling visible desktop table columns.
 */
export function ColumnVisibilityMenu<K extends string>({
  columns,
  visibleMap,
  onToggle,
  onReset,
  isCustomized = false,
  ariaLabel = '自定义显示列',
}: {
  columns: Array<DataTableColumnOption<K>>;
  visibleMap: Record<K, boolean>;
  onToggle: (key: K) => void;
  onReset: () => void;
  isCustomized?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placeAbove: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const width = 220;
    const estH = Math.min(310, columns.length * 32 + 52);
    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < estH && rect.top > estH;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const top = placeAbove ? Math.max(8, rect.top - 6) : Math.min(window.innerHeight - 16, rect.bottom + 6);
    setCoords((prev) =>
      prev && prev.top === top && prev.left === left && prev.placeAbove === placeAbove
        ? prev
        : { top, left, placeAbove }
    );
  }, [columns.length]);

  useLayoutEffect(() => {
    if (open) updatePos();
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const token = pushOverlayToken('column-menu');
    let scrollRaf: number | null = null;
    const schedulePos = () => {
      if (scrollRaf !== null) return;
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = null;
        updatePos();
      });
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopOverlayToken(token)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (e.key === 'Tab') {
        setOpen(false);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        const items = menuRef.current
          ? Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]:not([disabled])'))
          : [];
        if (items.length === 0) return;
        e.preventDefault();
        const curIdx = items.indexOf(document.activeElement as HTMLButtonElement);
        let nextIdx: number;
        if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = items.length - 1;
        else if (e.key === 'ArrowDown') nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % items.length;
        else nextIdx = curIdx < 0 ? items.length - 1 : (curIdx - 1 + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', schedulePos);
    window.addEventListener('scroll', schedulePos, true);
    return () => {
      popOverlayToken(token);
      if (scrollRaf !== null) window.cancelAnimationFrame(scrollRaf);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', schedulePos);
      window.removeEventListener('scroll', schedulePos, true);
    };
  }, [open, updatePos]);

  const activeCount = columns.filter((c) => visibleMap[c.key]).length;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-testid="desktop-column-picker-btn"
        onClick={() => setOpen((v) => !v)}
        className={`press inline-flex items-center gap-1.5 h-9 rounded-[var(--radius-control)] px-2.5 text-[12px] font-semibold cursor-pointer transition-colors border ${
          open || isCustomized
            ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)] hover:bg-[var(--surface-hover)]'
            : 'bg-[var(--surface)] text-[var(--text-secondary)] border-[var(--border)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
        }`}
      >
        <Columns3 className="h-3.5 w-3.5 shrink-0" />
        <span>列</span>
        <span className="num text-[11px] opacity-80">
          {activeCount}/{columns.length}
        </span>
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            data-testid="desktop-column-picker-menu"
            className="anim-pop popover-surface fixed z-[70] w-[220px] rounded-[12px] p-2 space-y-1.5"
            style={{
              top: coords.top,
              left: coords.left,
              transform: coords.placeAbove ? 'translateY(-100%)' : undefined,
            }}
          >
            <div className="flex items-center justify-between px-2 py-1" style={{ borderBottom: '1px solid var(--border)' }}>
              <span className="text-[11.5px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                显示数据列
              </span>
              {isCustomized && (
                <button
                  type="button"
                  onClick={onReset}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer hover:underline"
                  style={{ color: 'var(--accent)' }}
                >
                  <RotateCcw className="h-3 w-3" /> 恢复默认
                </button>
              )}
            </div>
            <div role="menu" aria-label={ariaLabel} className="space-y-0.5 max-h-[260px] overflow-y-auto">
              {columns.map((col) => {
                const checked = Boolean(visibleMap[col.key]);
                return (
                  <button
                    key={col.key}
                    type="button"
                    disabled={col.locked}
                    role="menuitemcheckbox"
                    aria-checked={checked}
                    onClick={() => !col.locked && onToggle(col.key)}
                    className="w-full flex items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12px] font-medium cursor-pointer transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed"
                    style={{ color: checked ? 'var(--text)' : 'var(--text-muted)' }}
                  >
                    <span className="truncate">{col.label}</span>
                    <span
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px]"
                      style={
                        checked
                          ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
                          : { backgroundColor: 'var(--surface-inset)', border: '1px solid var(--border)' }
                      }
                    >
                      {checked && <Check className="h-3 w-3" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
