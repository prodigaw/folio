import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { X, Check, ChevronDown, Search } from 'lucide-react';
import { isTopOverlayToken, popOverlayToken, pushOverlayToken, renderPortal } from './overlayCore';
import { Badge } from './actions';

// --- Segmented Control (semantically a radiogroup of mutually-exclusive choices) ---
export function handleGroupKeyDown<T extends string>(
  e: React.KeyboardEvent<HTMLDivElement>,
  values: T[],
  activeValue: T,
  onChange: (val: T) => void,
  itemSelector: string
) {
  if (values.length < 2) return;
  const idx = Math.max(0, values.indexOf(activeValue));
  let nextIdx = -1;
  if (e.key === 'ArrowRight') nextIdx = (idx + 1 + values.length) % values.length;
  else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + values.length) % values.length;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = values.length - 1;
  if (nextIdx === -1 || nextIdx === idx) return;
  e.preventDefault();
  onChange(values[nextIdx]);
  const els = e.currentTarget.querySelectorAll<HTMLButtonElement>(itemSelector);
  els[nextIdx]?.focus();
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = 'sm',
  block = false,
  ariaLabel,
}: {
  options: Array<{ value: T; label: string; badge?: string | number; disabled?: boolean; title?: string }>;
  value: T;
  onChange: (val: T) => void;
  size?: 'xs' | 'sm';
  block?: boolean;
  ariaLabel?: string;
}) {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const enabledValues = options.filter((o) => !o.disabled).map((o) => o.value);

  const measureThumb = useCallback(() => {
    const container = groupRef.current;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]');
    if (!activeBtn || activeBtn.offsetWidth <= 0) {
      setThumb((prev) => (prev === null ? prev : null));
      return;
    }
    const nextLeft = activeBtn.offsetLeft;
    const nextWidth = activeBtn.offsetWidth;
    setThumb((prev) =>
      prev && prev.left === nextLeft && prev.width === nextWidth ? prev : { left: nextLeft, width: nextWidth }
    );
  }, []);

  useLayoutEffect(() => {
    measureThumb();
  }, [value, options.length, size, block, measureThumb]);

  useEffect(() => {
    const container = groupRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measureThumb);
    ro.observe(container);
    return () => ro.disconnect();
  }, [measureThumb]);

  const hasMatchingValue = options.some((o) => o.value === value && !o.disabled);
  const firstEnabledValue = enabledValues[0];

  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={(e) =>
        handleGroupKeyDown(e, enabledValues, value, onChange, '[role="radio"]:not([disabled])')
      }
      className={`relative ${block ? 'flex w-full' : 'inline-flex'} max-w-full overflow-x-auto no-scrollbar items-center rounded-[10px] p-[3px] gap-[2px]`}
      style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
    >
      {thumb && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-[3px] bottom-[3px] left-0 rounded-[7.5px] transition-[transform,width] duration-200 ease-out"
          style={{
            width: `${thumb.width}px`,
            transform: `translateX(${thumb.left}px)`,
            backgroundColor: 'var(--surface-raised)',
            boxShadow: 'var(--shadow-thumb)',
          }}
        />
      )}
      {options.map((opt) => {
        const active = opt.value === value;
        const focusable = active || (!hasMatchingValue && opt.value === firstEnabledValue);
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            disabled={opt.disabled}
            title={opt.title}
            tabIndex={focusable ? 0 : -1}
            aria-checked={active}
            onClick={() => {
              if (!opt.disabled) onChange(opt.value);
            }}
            style={
              active && !thumb
                ? {
                    backgroundColor: 'var(--surface-raised)',
                    boxShadow: 'var(--shadow-thumb)',
                  }
                : undefined
            }
            className={`relative z-[1] ${block ? 'flex-1 justify-center' : ''} inline-flex items-center gap-1.5 rounded-[7.5px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              active ? 'text-[var(--text)]' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
            } disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:text-[var(--text-muted)] ${
              size === 'xs' ? 'px-2.5 py-1 text-[11.5px]' : 'px-3 py-1.5 text-[12.5px]'
            }`}
          >
            <span>{opt.label}</span>
            {opt.badge !== undefined && (
              <span
                className="num text-[10px] px-1.5 rounded-md leading-[15px]"
                style={{ backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }}
              >
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// --- Custom Accessible SelectPopover (replaces native OS <select> with Meridian styling) ---
export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  badge?: string;
  badgeTone?: 'neutral' | 'accent' | 'info' | 'success' | 'warning';
  disabled?: boolean;
}

export function SelectPopover<T extends string = string>({
  value,
  onChange,
  options,
  ariaLabel,
  placeholder = '请选择',
  leadingIcon,
  size = 'sm',
  align = 'left',
  fullWidth = false,
  disabled = false,
  className = '',
  popoverMinWidth = 210,
  testId,
}: {
  value: T;
  onChange: (val: T) => void;
  options: Array<SelectOption<T>>;
  ariaLabel?: string;
  placeholder?: string;
  leadingIcon?: React.ReactNode;
  size?: 'xs' | 'sm' | 'md';
  align?: 'left' | 'right';
  fullWidth?: boolean;
  disabled?: boolean;
  className?: string;
  popoverMinWidth?: number;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [focusIdx, setFocusIdx] = useState(0);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number; placeAbove: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();

  const selectedOpt = options.find((o) => o.value === value);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const maxViewportW = Math.max(160, window.innerWidth - 16);
    const width = Math.min(maxViewportW, Math.max(rect.width, popoverMinWidth));
    const estH = Math.min(320, options.length * 44 + 16);
    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < estH && rect.top > estH;
    let left = align === 'right' ? rect.right - width : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    const top = placeAbove ? Math.max(8, rect.top - 6) : Math.min(window.innerHeight - 16, rect.bottom + 6);
    setCoords((prev) =>
      prev &&
      Math.abs(prev.top - top) < 0.5 &&
      Math.abs(prev.left - left) < 0.5 &&
      Math.abs(prev.width - width) < 0.5 &&
      prev.placeAbove === placeAbove
        ? prev
        : { top, left, width, placeAbove }
    );
  }, [align, options.length, popoverMinWidth]);

  const prevOpenRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const focusIdxRef = useRef(focusIdx);
  focusIdxRef.current = focusIdx;

  useLayoutEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) return;
    updatePosition();
    const opts = optionsRef.current;
    if (justOpened) {
      const selIdx = Math.max(0, opts.findIndex((o) => o.value === value && !o.disabled));
      setFocusIdx(selIdx);
    } else if (opts.length > 0) {
      setFocusIdx((prev) => (prev >= opts.length ? Math.max(0, opts.length - 1) : prev));
    }
  }, [open, updatePosition, options.length, value]);

  useEffect(() => {
    if (!open) return;
    const token = pushOverlayToken('select-popover');
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    let posRaf = 0;
    const onScrollOrResize = () => {
      if (posRaf) return;
      posRaf = requestAnimationFrame(() => {
        posRaf = 0;
        updatePosition();
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopOverlayToken(token)) return;
      const opts = optionsRef.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'Tab') {
        setOpen(false);
      } else if (e.key === 'Home') {
        e.preventDefault();
        const firstEnabled = opts.findIndex((o) => !o.disabled);
        if (firstEnabled >= 0) setFocusIdx(firstEnabled);
      } else if (e.key === 'End') {
        e.preventDefault();
        for (let k = opts.length - 1; k >= 0; k--) {
          if (!opts[k]?.disabled) {
            setFocusIdx(k);
            break;
          }
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusIdx((i) => {
          for (let step = 1; step <= opts.length; step++) {
            const next = (i + step) % opts.length;
            if (!opts[next]?.disabled) return next;
          }
          return i;
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusIdx((i) => {
          for (let step = 1; step <= opts.length; step++) {
            const next = (i - step + opts.length) % opts.length;
            if (!opts[next]?.disabled) return next;
          }
          return i;
        });
      } else if (e.key === 'Enter' || e.key === ' ') {
        const picked = opts[focusIdxRef.current];
        if (picked && !picked.disabled) {
          e.preventDefault();
          onChangeRef.current(picked.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      if (posRaf) cancelAnimationFrame(posRaf);
      popOverlayToken(token);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open || !menuRef.current) return;
    const focusedEl = menuRef.current.querySelector<HTMLElement>(`[data-opt-idx="${focusIdx}"]`);
    focusedEl?.scrollIntoView?.({ block: 'nearest' });
  }, [open, focusIdx]);

  const heightCls = size === 'xs' ? 'h-8 px-2.5 text-[12px]' : size === 'md' ? 'h-10 px-3 text-[13.5px]' : 'h-9 px-3 text-[12.5px]';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && options[focusIdx] ? `${listId}-opt-${focusIdx}` : undefined}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={`press ${/\bhidden\b/.test(className) ? '' : 'inline-flex '}items-center justify-between gap-2 rounded-[var(--radius-control)] font-medium cursor-pointer transition-colors bg-[var(--surface)] text-[var(--text)] border ${
          open ? 'border-[var(--accent)]' : 'border-[var(--border)] hover:border-[var(--border-strong)]'
        } hover:bg-[var(--surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed ${heightCls} ${
          fullWidth ? 'w-full' : 'w-auto'
        } ${className}`}
        style={{
          boxShadow: open ? '0 0 0 3px var(--accent-soft)' : 'var(--shadow-control)',
        }}
      >
        <span className="flex items-center gap-1.5 min-w-0 truncate">
          {leadingIcon && (
            <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>
              {leadingIcon}
            </span>
          )}
          <span className="truncate">{selectedOpt?.label ?? placeholder}</span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          style={{ color: 'var(--text-muted)' }}
        />
      </button>

      {open &&
        coords &&
        renderPortal(
          <div
            ref={menuRef}
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            className="anim-pop popover-surface fixed z-[70] rounded-[12px] p-1.5 max-h-[320px] overflow-y-auto"
            style={{
              top: coords.top,
              left: coords.left,
              width: coords.width,
              transform: coords.placeAbove ? 'translateY(-100%)' : undefined,
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isFocused = idx === focusIdx;
              return (
                <button
                  key={opt.value}
                  id={`${listId}-opt-${idx}`}
                  type="button"
                  role="option"
                  data-opt-idx={idx}
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onMouseEnter={() => setFocusIdx(idx)}
                  onClick={() => {
                    if (opt.disabled) return;
                    onChange(opt.value);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className="w-full flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: isSelected
                      ? 'var(--accent-soft)'
                      : isFocused
                      ? 'var(--surface-hover)'
                      : 'transparent',
                    color: isSelected ? 'var(--text)' : 'var(--text-secondary)',
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={`text-[12.5px] truncate ${isSelected ? 'font-semibold' : 'font-medium'}`}>
                        {opt.label}
                      </span>
                      {opt.badge && (
                        <Badge tone={opt.badgeTone ?? 'neutral'} className="shrink-0">
                          {opt.badge}
                        </Badge>
                      )}
                    </div>
                    {opt.description && (
                      <div className="text-[11px] truncate mt-0.5 num" style={{ color: 'var(--text-muted)' }}>
                        {opt.description}
                      </div>
                    )}
                  </div>
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
                </button>
              );
            })}
          </div>
        )}
    </>
  );
}

// --- Switch ---
export const Switch: React.FC<{
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
  label?: string;
}> = ({ checked, disabled, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    style={{
      backgroundColor: checked ? 'var(--accent)' : 'var(--surface-hover)',
      boxShadow: checked ? 'none' : 'inset 0 0 0 1px var(--border-strong)',
    }}
    className="relative inline-flex h-[26px] w-[44px] shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
  >
    <span
      className={`inline-block h-5 w-5 transform rounded-full transition-transform duration-200 ${
        checked ? 'translate-x-[21px]' : 'translate-x-[3px]'
      }`}
      style={{
        backgroundColor: checked ? 'var(--accent-contrast)' : 'var(--surface-raised)',
        boxShadow: '0 1px 4px rgba(0,0,0,0.28), inset 0 0 0 1px rgba(0,0,0,0.08)',
      }}
    />
  </button>
);

// --- Unified Filter SearchInput ---
export const SearchInput: React.FC<{
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  size?: 'sm' | 'md';
  pill?: boolean;
  className?: string;
}> = ({
  value,
  onChange,
  placeholder = '搜索代码或名称…',
  ariaLabel,
  size = 'sm',
  pill = false,
  className = '',
}) => (
  <div className={`relative ${className}`}>
    <Search
      className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
      style={{ color: 'var(--text-muted)' }}
    />
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={ariaLabel || placeholder}
      className={`field pl-8 pr-7 ${size === 'md' ? 'h-10 text-[13.5px]' : 'h-9 text-[12.5px]'} ${
        pill ? '!rounded-full' : ''
      }`}
    />
    {value && (
      <button
        type="button"
        onClick={() => onChange('')}
        aria-label="清除搜索"
        className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
        style={{ color: 'var(--text-muted)' }}
      >
        <X className="h-3 w-3" />
      </button>
    )}
  </div>
);
