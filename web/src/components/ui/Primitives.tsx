import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, AlertTriangle, Check, CheckCircle2, ChevronDown, Info, AlertCircle, RefreshCw, Search } from 'lucide-react';
import { useOverlayNotifications } from '../../context/PreferencesContext';
import { directionBg, directionColor } from '../../utils/format';

/*
 * Folio "Meridian" UI primitives.
 * All colors flow through semantic CSS tokens (see styles/index.css).
 * Market up/down tokens and system status tokens are never mixed.
 */

// --- Shared Overlay Stack & Ref-Counted Body Scroll Lock ---
const overlayStack: symbol[] = [];
let scrollLockCount = 0;
let savedBodyOverflow: string | null = null;

export function hasOpenOverlay(): boolean {
  return overlayStack.length > 0;
}

export function acquireBodyScrollLock(): void {
  if (typeof document === 'undefined') return;
  if (scrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLockCount += 1;
}

export function releaseBodyScrollLock(): void {
  if (typeof document === 'undefined' || scrollLockCount === 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow ?? '';
    savedBodyOverflow = null;
  }
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialogOverlay(
  open: boolean,
  onClose: () => void,
  dialogRef: React.RefObject<HTMLElement | null>,
  options: { autoFocus?: boolean } = {}
): void {
  const { autoFocus = true } = options;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const token = Symbol('overlay');
    overlayStack.push(token);
    acquireBodyScrollLock();

    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let raf = 0;
    if (autoFocus) {
      raf = window.requestAnimationFrame(() => {
        const el = dialogRef.current;
        if (!el || el.contains(document.activeElement)) return;
        const first = el.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        if (first) first.focus();
        else el.focus();
      });
    }

    const onKey = (e: KeyboardEvent) => {
      if (overlayStack[overlayStack.length - 1] !== token) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (node) => node.offsetParent !== null || node.getClientRects().length > 0
        );
        if (focusables.length === 0) {
          e.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!active || active === last || !dialogRef.current.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      const idx = overlayStack.lastIndexOf(token);
      if (idx !== -1) overlayStack.splice(idx, 1);
      releaseBodyScrollLock();
      if (prevFocused && document.contains(prevFocused)) {
        prevFocused.focus();
      }
    };
  }, [open, dialogRef, autoFocus]);
}

function renderPortal(node: React.ReactNode): React.ReactNode {
  return typeof document !== 'undefined' && document.body ? createPortal(node, document.body) : node;
}

// --- Button ---
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'market-buy' | 'market-sell' | 'soft';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  pill?: boolean;
  loading?: boolean;
  block?: boolean;
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'secondary',
  size = 'md',
  pill = false,
  loading = false,
  block = false,
  disabled,
  className = '',
  children,
  ...rest
}) => {
  const sizeCls =
    size === 'xs'
      ? `h-7 px-2.5 text-xs gap-1 ${pill ? 'rounded-full' : 'rounded-[8px]'}`
      : size === 'sm'
      ? `h-8 px-3 text-[12.5px] gap-1.5 ${pill ? 'rounded-full' : 'rounded-[9px]'}`
      : size === 'lg'
      ? `h-11 px-5 text-[14.5px] gap-2 ${pill ? 'rounded-full' : 'rounded-[11px]'}`
      : `h-9.5 px-4 text-[13.5px] gap-2 ${pill ? 'rounded-full' : 'rounded-[10px]'}`;

  const variantStyle: Record<NonNullable<ButtonProps['variant']>, React.CSSProperties> = {
    primary: {
      backgroundColor: 'var(--cta-bg)',
      color: 'var(--cta-text)',
      border: '1px solid transparent',
      boxShadow: '0 2px 8px -4px rgba(20, 18, 15, 0.35), inset 0 1px 0 rgba(255,255,255,0.12)',
    },
    secondary: {
      backgroundColor: 'var(--surface)',
      color: 'var(--text)',
      border: '1px solid var(--border)',
      boxShadow: '0 1px 2px rgba(28, 25, 23, 0.03)',
    },
    soft: {
      backgroundColor: 'var(--accent-soft)',
      color: 'var(--accent)',
      border: '1px solid color-mix(in srgb, var(--accent) 18%, transparent)',
    },
    ghost: { backgroundColor: 'transparent', color: 'var(--text-secondary)', border: '1px solid transparent' },
    // System danger ALWAYS crimson — completely decoupled from US/CN updown scheme!
    danger: {
      backgroundColor: 'var(--status-danger)',
      color: 'var(--status-danger-contrast, #ffffff)',
      border: '1px solid transparent',
    },
    'market-buy': {
      backgroundColor: 'var(--market-up)',
      color: 'var(--market-up-contrast, #ffffff)',
      border: '1px solid transparent',
    },
    'market-sell': {
      backgroundColor: 'var(--market-down)',
      color: 'var(--market-down-contrast, #ffffff)',
      border: '1px solid transparent',
    },
  };

  const hoverCls =
    variant === 'secondary' || variant === 'ghost'
      ? 'hover:bg-[var(--surface-hover)] hover:text-[var(--text)] hover:border-[var(--border-strong)]'
      : 'hover:opacity-92';

  return (
    <button
      {...rest}
      disabled={disabled || loading}
      style={{ ...variantStyle[variant], ...rest.style }}
      className={`press inline-flex items-center justify-center font-semibold tracking-tight select-none cursor-pointer whitespace-nowrap transition-[filter,background-color,color] disabled:opacity-40 disabled:saturate-50 disabled:cursor-not-allowed disabled:active:scale-100 ${hoverCls} ${sizeCls} ${
        block ? 'w-full' : ''
      } ${className}`}
    >
      {loading && (
        <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
      )}
      {children}
    </button>
  );
};

// --- IconButton ---
export const IconButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; size?: 'sm' | 'md'; label: string }
> = ({ active = false, size = 'md', label, className = '', children, style, ...rest }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    {...rest}
    style={{
      color: active ? 'var(--accent)' : 'var(--text-secondary)',
      backgroundColor: active ? 'var(--accent-soft)' : undefined,
      ...style,
    }}
    className={`press inline-flex items-center justify-center rounded-xl cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)] disabled:opacity-40 disabled:cursor-not-allowed ${
      size === 'sm' ? 'h-8 w-8' : 'h-9 w-9'
    } ${className}`}
  >
    {children}
  </button>
);

// --- StatusBadge (strictly uses invariant system status tokens) ---
export const Badge: React.FC<{
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'up' | 'down' | 'accent';
  numeric?: boolean;
  className?: string;
  dot?: boolean;
  children: React.ReactNode;
}> = ({ tone = 'neutral', numeric = false, className = '', dot = false, children }) => {
  const map: Record<string, React.CSSProperties> = {
    neutral: {
      backgroundColor: 'var(--surface-subtle)',
      color: 'var(--text-secondary)',
      boxShadow: 'inset 0 0 0 1px var(--border)',
    },
    accent: { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' },
    info: { backgroundColor: 'var(--status-info-soft)', color: 'var(--status-info)' },
    success: { backgroundColor: 'var(--status-success-soft)', color: 'var(--status-success)' },
    warning: { backgroundColor: 'var(--status-warning-soft)', color: 'var(--status-warning)' },
    danger: { backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' },
    up: { backgroundColor: 'var(--market-up-soft)', color: 'var(--market-up)' },
    down: { backgroundColor: 'var(--market-down-soft)', color: 'var(--market-down)' },
  };
  return (
    <span
      style={map[tone]}
      className={`${numeric ? 'num ' : ''}inline-flex items-center gap-1 rounded-[6px] px-1.5 py-[3px] text-[10.5px] font-semibold leading-none whitespace-nowrap ${className}`}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
};

// --- Market Delta Pill ---
export const DeltaPill: React.FC<{
  value: number | null | undefined;
  text: string;
  pill?: boolean;
  className?: string;
}> = ({ value, text, pill = true, className = '' }) => {
  if (!pill) {
    return (
      <span className={`num font-semibold ${className}`} style={{ color: directionColor(value) }}>
        {text}
      </span>
    );
  }
  return (
    <span
      className={`num inline-flex items-center rounded-[6px] px-1.5 py-[3px] text-[11.5px] font-semibold leading-none ${className}`}
      style={{ color: directionColor(value), backgroundColor: directionBg(value) }}
    >
      {text}
    </span>
  );
};

// --- Subtle Live Quote Tick Flash (respects US/CN market tokens & prefers-reduced-motion) ---
export const PriceTick: React.FC<{
  value: number | null | undefined;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}> = ({ value, children, className = '', style }) => {
  const prevRef = useRef<number | null | undefined>(value);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = value;
    if (
      prev !== null &&
      prev !== undefined &&
      value !== null &&
      value !== undefined &&
      Number.isFinite(prev) &&
      Number.isFinite(value) &&
      Math.abs(value - prev) > 1e-6
    ) {
      setFlash(value > prev ? 'up' : 'down');
      const timer = window.setTimeout(() => setFlash(null), 440);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [value]);

  const flashCls = flash === 'up' ? 'tick-up' : flash === 'down' ? 'tick-down' : '';
  return (
    <span className={`inline-block px-0.5 -mx-0.5 ${flashCls} ${className}`} style={style}>
      {children}
    </span>
  );
};

// --- Smooth Animated Digits (rAF cubic-out interpolation respecting prefers-reduced-motion) ---
export const AnimatedNumber: React.FC<{
  value: number | null | undefined;
  format: (val: number) => string;
  fallback?: string;
  disabled?: boolean;
  durationMs?: number;
  className?: string;
  style?: React.CSSProperties;
}> = ({ value, format, fallback = '—', disabled = false, durationMs = 280, className = '', style }) => {
  const valid = value !== null && value !== undefined && Number.isFinite(value);
  const [display, setDisplay] = useState<number | null>(valid ? value : null);
  const currentRef = useRef<number | null>(valid ? value : null);

  useEffect(() => {
    if (!valid) {
      currentRef.current = null;
      setDisplay(null);
      return;
    }
    const target = value as number;
    const from = currentRef.current;
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (
      disabled ||
      reduced ||
      from === null ||
      Math.abs(target - from) < 1e-6 ||
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function' ||
      document.visibilityState === 'hidden'
    ) {
      currentRef.current = target;
      setDisplay(target);
      return;
    }

    let rafId = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(1, elapsed / Math.max(80, durationMs));
      const eased = 1 - Math.pow(1 - t, 3);
      const next = from + (target - from) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        currentRef.current = target;
        setDisplay(target);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      currentRef.current = target;
    };
  }, [valid, value, disabled, durationMs]);

  return (
    <span className={`num ${className}`} style={style}>
      {display !== null && Number.isFinite(display) ? format(display) : fallback}
    </span>
  );
};

// --- Compact Inline 52-Week Range Bar ---
export const Range52WBar: React.FC<{
  price: number | null | undefined;
  low: number | null | undefined;
  high: number | null | undefined;
  className?: string;
}> = ({ price, low, high, className = 'w-16' }) => {
  if (
    price === null ||
    price === undefined ||
    low === null ||
    low === undefined ||
    high === null ||
    high === undefined ||
    !Number.isFinite(price) ||
    !Number.isFinite(low) ||
    !Number.isFinite(high) ||
    high <= low ||
    low <= 0
  ) {
    return (
      <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
        —
      </span>
    );
  }
  const pct = Math.max(0, Math.min(100, ((price - low) / (high - low)) * 100));
  const dotColor = pct >= 85 ? 'var(--market-up)' : pct <= 18 ? 'var(--market-down)' : 'var(--accent)';
  return (
    <div
      className="inline-flex flex-col items-end gap-0.5"
      title={`52W 区间: $${low.toFixed(2)} – $${high.toFixed(2)}（当前分位 ${pct.toFixed(0)}%）`}
    >
      <div className={`relative h-1.5 rounded-full ${className}`} style={{ backgroundColor: 'var(--surface-inset)' }}>
        <div
          className="h-full rounded-full opacity-45"
          style={{ width: `${Math.max(6, pct)}%`, backgroundColor: dotColor }}
        />
        <span
          className="absolute top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full"
          style={{
            left: `calc(${pct}% - 5px)`,
            backgroundColor: dotColor,
            boxShadow: '0 0 0 1.5px var(--surface)',
          }}
        />
      </div>
      <span className="num text-[10px] leading-none" style={{ color: 'var(--text-muted)' }}>
        {pct.toFixed(0)}%
      </span>
    </div>
  );
};

// --- Card ---
export const Card: React.FC<{
  title?: string;
  subtitle?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  accentIcon?: boolean;
  headerDivider?: boolean;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}> = ({
  title,
  subtitle,
  action,
  icon,
  accentIcon = false,
  headerDivider = false,
  className = '',
  bodyClassName = '',
  children,
}) => (
  <section className={`card-surface h-full flex flex-col overflow-hidden ${className}`}>
    {(title || action) && (
      <header
        className="shrink-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
        style={{
          paddingInline: 'var(--ws-card-pad)',
          paddingTop: 'var(--ws-card-header-py)',
          paddingBottom: headerDivider ? 'calc(var(--ws-card-header-py) * 0.78)' : 'calc(var(--ws-card-header-py) * 0.55)',
          borderBottom: headerDivider ? '1px solid var(--border)' : undefined,
        }}
      >
        <div className="min-w-0 flex items-center gap-2">
          {icon && (
            <span
              className={`inline-flex shrink-0 items-center justify-center ${
                accentIcon ? 'h-7 w-7 rounded-[9px]' : 'h-5 w-5'
              }`}
              style={
                accentIcon
                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                  : { color: 'var(--text-muted)' }
              }
            >
              {icon}
            </span>
          )}
          <div className="min-w-0">
            {title && <h2 className="text-[14px] font-semibold tracking-[-0.01em] leading-snug truncate">{title}</h2>}
            {subtitle && (
              <p className="text-[11.5px] mt-0.5 leading-snug truncate" style={{ color: 'var(--text-muted)' }}>
                {subtitle}
              </p>
            )}
          </div>
        </div>
        {action && <div className="flex flex-wrap items-center gap-1.5 shrink-0">{action}</div>}
      </header>
    )}
    <div
      style={
        bodyClassName
          ? undefined
          : {
              paddingInline: 'var(--ws-card-pad)',
              paddingBottom: 'var(--ws-card-pad)',
              paddingTop: title || action ? 'calc(var(--ws-card-pad) * 0.45)' : 'var(--ws-card-pad)',
            }
      }
      className={`flex-1 min-h-0 overflow-y-auto ${bodyClassName}`}
    >
      {children}
    </div>
  </section>
);

// --- Stat tile (label + big number + optional delta/hint) ---
export const StatTile: React.FC<{
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  valueColor?: string;
  size?: 'md' | 'lg' | 'xl';
  className?: string;
}> = ({ label, value, hint, valueColor, size = 'md', className = '' }) => (
  <div className={`min-w-0 flex flex-col gap-1 ${className}`}>
    <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
      {label}
    </div>
    <div
      className={`num font-semibold tracking-tight truncate ${
        size === 'xl'
          ? 'text-[34px] sm:text-[40px] leading-none'
          : size === 'lg'
          ? 'text-[24px] leading-tight'
          : 'text-[18px] leading-tight'
      }`}
      style={{ color: valueColor ?? 'var(--text)' }}
    >
      {value}
    </div>
    {hint && (
      <div className="num text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
        {hint}
      </div>
    )}
  </div>
);

// --- Unified KPI Metric Card ---
export const MetricCard: React.FC<{
  label: React.ReactNode;
  value: React.ReactNode;
  sub?: React.ReactNode;
  hero?: boolean;
  surface?: 'card' | 'subtle';
  tone?: 'neutral' | 'market-up' | 'market-down' | 'status-success' | 'status-warning' | 'status-danger' | 'accent';
  className?: string;
}> = ({ label, value, sub, hero = false, surface = 'card', tone = 'neutral', className = '' }) => {
  const colorMap: Record<string, string> = {
    neutral: 'var(--text)',
    'market-up': 'var(--market-up)',
    'market-down': 'var(--market-down)',
    'status-success': 'var(--status-success)',
    'status-warning': 'var(--status-warning)',
    'status-danger': 'var(--status-danger)',
    accent: 'var(--accent)',
  };
  const surfaceCls = hero ? 'hero-surface' : surface === 'subtle' ? 'subtle-surface rounded-2xl' : 'card-surface';
  return (
    <div className={`${surfaceCls} p-4 ${className}`}>
      <StatTile label={label} value={value} hint={sub} valueColor={colorMap[tone] ?? 'var(--text)'} size="lg" />
    </div>
  );
};

// --- Section header (for groups inside a page) ---
export const SectionHeader: React.FC<{
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}> = ({ title, description, action, className = '' }) => (
  <div className={`flex flex-wrap items-end justify-between gap-2 ${className}`}>
    <div className="min-w-0">
      <h3 className="text-[15px] font-semibold tracking-tight">{title}</h3>
      {description && (
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
          {description}
        </p>
      )}
    </div>
    {action && <div className="flex items-center gap-1.5">{action}</div>}
  </div>
);

// --- Segmented Control (semantically a radiogroup of mutually-exclusive choices) ---
function handleGroupKeyDown<T extends string>(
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
      setThumb(null);
      return;
    }
    setThumb({ left: activeBtn.offsetLeft, width: activeBtn.offsetWidth });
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
            boxShadow: '0 1px 3px rgba(20,18,15,0.12), inset 0 0 0 1px var(--border-strong)',
          }}
        />
      )}
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            disabled={opt.disabled}
            title={opt.title}
            tabIndex={active ? 0 : -1}
            aria-checked={active}
            onClick={() => {
              if (!opt.disabled) onChange(opt.value);
            }}
            style={
              active
                ? {
                    color: 'var(--text)',
                    ...(thumb
                      ? {}
                      : {
                          backgroundColor: 'var(--surface-raised)',
                          boxShadow: '0 1px 3px rgba(20,18,15,0.12), inset 0 0 0 1px var(--border-strong)',
                        }),
                  }
                : { color: 'var(--text-muted)' }
            }
            className={`relative z-[1] ${block ? 'flex-1 justify-center' : ''} inline-flex items-center gap-1.5 rounded-[7.5px] font-semibold whitespace-nowrap transition-colors cursor-pointer hover:text-[var(--text)] disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:text-[var(--text-muted)] ${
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
    const width = Math.max(rect.width, popoverMinWidth);
    const estH = Math.min(320, options.length * 44 + 16);
    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < estH && rect.top > estH;
    let left = align === 'right' ? rect.right - width : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    const top = placeAbove ? Math.max(8, rect.top - 6) : Math.min(window.innerHeight - 16, rect.bottom + 6);
    setCoords({ top, left, width, placeAbove });
  }, [align, options.length, popoverMinWidth]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const selIdx = Math.max(0, options.findIndex((o) => o.value === value && !o.disabled));
    setFocusIdx(selIdx);
  }, [open, updatePosition, options, value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScrollOrResize = () => updatePosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusIdx((i) => {
          for (let step = 1; step <= options.length; step++) {
            const next = (i + step) % options.length;
            if (!options[next]?.disabled) return next;
          }
          return i;
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusIdx((i) => {
          for (let step = 1; step <= options.length; step++) {
            const next = (i - step + options.length) % options.length;
            if (!options[next]?.disabled) return next;
          }
          return i;
        });
      } else if (e.key === 'Enter' || e.key === ' ') {
        const picked = options[focusIdx];
        if (picked && !picked.disabled) {
          e.preventDefault();
          onChange(picked.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, options, focusIdx, onChange, updatePosition]);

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
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={`press ${/\bhidden\b/.test(className) ? '' : 'inline-flex '}items-center justify-between gap-2 rounded-[var(--radius-control)] font-medium cursor-pointer transition-colors hover:bg-[var(--surface-hover)] hover:border-[var(--border-strong)] disabled:opacity-45 disabled:cursor-not-allowed ${heightCls} ${
          fullWidth ? 'w-full' : 'w-auto'
        } ${className}`}
        style={{
          backgroundColor: 'var(--surface)',
          border: `1px solid ${open ? 'var(--accent)' : 'var(--border)'}`,
          color: 'var(--text)',
          boxShadow: open ? '0 0 0 3px var(--accent-soft)' : undefined,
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
                  type="button"
                  role="option"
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
      className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform duration-200 ${
        checked ? 'translate-x-[21px]' : 'translate-x-[3px]'
      }`}
      style={{ boxShadow: '0 2px 6px rgba(0,0,0,0.25)' }}
    />
  </button>
);

// --- EmptyState (guarantees action prop renders cleanly) ---
export const EmptyState: React.FC<{
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  compact?: boolean;
}> = ({ icon, title, description, action, compact = false }) => (
  <div className={`flex flex-col items-center justify-center text-center ${compact ? 'py-6 px-3' : 'py-12 px-4'}`}>
    {icon && (
      <div
        className={`flex items-center justify-center ${compact ? 'mb-2.5 h-10 w-10 rounded-xl' : 'mb-4 h-14 w-14 rounded-[18px]'}`}
        style={{
          background: 'linear-gradient(180deg, var(--surface-hover), var(--surface-subtle))',
          color: 'var(--text-secondary)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        {icon}
      </div>
    )}
    <h3 className={compact ? 'text-[13.5px] font-semibold tracking-tight' : 'text-[15px] font-semibold tracking-tight'}>
      {title}
    </h3>
    {description && (
      <p
        className={`${compact ? 'mt-1 max-w-xs text-[12px]' : 'mt-1.5 max-w-sm text-[12.5px]'} leading-relaxed`}
        style={{ color: 'var(--text-muted)' }}
      >
        {description}
      </p>
    )}
    {action && <div className={`${compact ? 'mt-3' : 'mt-5'} flex flex-wrap items-center justify-center gap-2`}>{action}</div>}
  </div>
);

// --- Unified QueryErrorPanel (system danger tokens strictly decoupled from market scheme) ---
export const QueryErrorPanel: React.FC<{
  title: string;
  message?: string;
  error?: unknown;
  onRetry?: () => void;
  compact?: boolean;
}> = ({ title, message, error, onRetry, compact = false }) => {
  const errDetail =
    message ||
    (error instanceof Error && error.message) ||
    '数据加载失败，请检查网络连接或稍后重试';
  return (
    <div
      role="alert"
      className={`flex flex-col items-center justify-center text-center rounded-2xl ${
        compact ? 'py-6 px-3' : 'py-10 px-4'
      }`}
      style={{
        backgroundColor: 'var(--status-danger-soft)',
        boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-danger) 28%, transparent)',
      }}
    >
      <AlertTriangle className={`${compact ? 'h-5 w-5 mb-2' : 'h-7 w-7 mb-2.5'}`} style={{ color: 'var(--status-danger)' }} />
      <div className={`${compact ? 'text-[13.5px]' : 'text-[14.5px]'} font-semibold`} style={{ color: 'var(--text)' }}>
        {title}
      </div>
      <p className="mt-1 max-w-md text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        {errDetail}
      </p>
      {onRetry && (
        <div className="mt-4">
          <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" /> 重新加载
          </Button>
        </div>
      )}
    </div>
  );
};

// --- Unified AlertBanner ---
export const AlertBanner: React.FC<{
  tone?: 'info' | 'warning' | 'danger' | 'accent';
  icon?: React.ReactNode;
  title?: string;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}> = ({ tone = 'info', icon, title, action, className = '', children }) => {
  const palette: Record<'info' | 'warning' | 'danger' | 'accent', { bg: string; border: string; color: string }> = {
    info: {
      bg: 'var(--status-info-soft)',
      border: 'color-mix(in srgb, var(--status-info) 28%, transparent)',
      color: 'var(--status-info)',
    },
    warning: {
      bg: 'var(--status-warning-soft)',
      border: 'color-mix(in srgb, var(--status-warning) 28%, transparent)',
      color: 'var(--status-warning)',
    },
    danger: {
      bg: 'var(--status-danger-soft)',
      border: 'color-mix(in srgb, var(--status-danger) 28%, transparent)',
      color: 'var(--status-danger)',
    },
    accent: {
      bg: 'var(--accent-soft)',
      border: 'color-mix(in srgb, var(--accent) 28%, transparent)',
      color: 'var(--accent)',
    },
  };
  const st = palette[tone];
  const defaultIcon =
    tone === 'danger' ? (
      <AlertCircle className="h-4 w-4 shrink-0" />
    ) : tone === 'warning' ? (
      <AlertTriangle className="h-4 w-4 shrink-0" />
    ) : (
      <Info className="h-4 w-4 shrink-0" />
    );

  return (
    <div
      role={tone === 'danger' ? 'alert' : undefined}
      className={`rounded-2xl px-4 py-3 text-[12.5px] leading-relaxed flex flex-wrap sm:flex-nowrap items-start justify-between gap-3 ${className}`}
      style={{
        backgroundColor: st.bg,
        boxShadow: `inset 0 0 0 1px ${st.border}`,
        color: 'var(--text)',
      }}
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <span className="mt-0.5 shrink-0" style={{ color: st.color }}>
          {icon ?? defaultIcon}
        </span>
        <div className="min-w-0 flex-1">
          {title && (
            <div className="font-semibold text-[13px] mb-0.5" style={{ color: st.color }}>
              {title}
            </div>
          )}
          <div style={{ color: 'var(--text-secondary)' }}>{children}</div>
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
};

// --- Shared Linear ProgressBar ---
export const ProgressBar: React.FC<{
  value: number;
  max?: number;
  color?: string;
  height?: 'xs' | 'sm';
  className?: string;
}> = ({ value, max = 100, color = 'var(--accent)', height = 'xs', className = '' }) => {
  const safeMax = max > 0 && Number.isFinite(max) ? max : 100;
  const pct = Number.isFinite(value) ? Math.max(0, Math.min(100, (value / safeMax) * 100)) : 0;
  return (
    <div
      className={`w-full overflow-hidden rounded-full ${height === 'sm' ? 'h-2' : 'h-1.5'} ${className}`}
      style={{ backgroundColor: 'var(--surface-hover)' }}
    >
      <div
        className="h-full rounded-full transition-[width] duration-300"
        style={{ width: `${pct}%`, backgroundColor: color }}
      />
    </div>
  );
};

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

// --- Modal (Portaled Desktop dialog / Mobile bottom sheet with ARIA label & Focus Trap) ---
export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title?: string;
  ariaLabel?: string;
  maxWidth?: string;
  alignTop?: boolean;
  zIndexClass?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, ariaLabel, maxWidth = 'max-w-lg', alignTop = false, zIndexClass = 'z-50', children }) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogOverlay(open, onClose, dialogRef);

  if (!open) return null;

  return renderPortal(
    <div
      className={`anim-fade fixed inset-0 ${zIndexClass} flex justify-center backdrop-blur-sm p-0 sm:p-6 ${
        alignTop ? 'items-start pt-4 sm:pt-[12vh] px-3' : 'items-end sm:items-center'
      }`}
      style={{ backgroundColor: 'var(--backdrop-scrim)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={!title ? ariaLabel || '对话框' : undefined}
        tabIndex={-1}
        className={`popover-surface w-full ${maxWidth} max-h-[92dvh] flex flex-col overflow-hidden outline-none ${
          alignTop ? 'rounded-3xl anim-pop' : 'rounded-t-[28px] sm:rounded-3xl anim-sheet'
        }`}
        style={{ paddingBottom: alignTop ? undefined : 'env(safe-area-inset-bottom)' }}
      >
        {!alignTop && (
          <div className="flex justify-center pt-2.5 shrink-0 sm:hidden">
            <span className="h-1 w-10 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
          </div>
        )}
        {title && (
          <div className="shrink-0 flex items-center justify-between gap-3 px-5 sm:px-6 pt-4 pb-1">
            <h3 id={titleId} className="text-[17px] font-semibold tracking-tight">
              {title}
            </h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="press inline-flex h-8 w-8 items-center justify-center rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
              style={{ color: 'var(--text-muted)', backgroundColor: 'var(--surface-subtle)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 pt-3 pb-5 sm:pb-6">{children}</div>
      </div>
    </div>
  );
};

// --- Unified Drawer / Bottom Sheet (Portaled, focus-trapped, ref-counted scroll lock) ---
export const Drawer: React.FC<{
  open: boolean;
  onClose: () => void;
  title?: string;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  ariaLabel?: string;
  maxWidth?: string;
  mobileHeight?: string;
  zIndexClass?: string;
  backdropClassName?: string;
  dataTestId?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}> = ({
  open,
  onClose,
  title,
  header,
  footer,
  ariaLabel,
  maxWidth = 'sm:max-w-[480px]',
  mobileHeight = 'h-[92dvh]',
  zIndexClass = 'z-50',
  backdropClassName = '',
  dataTestId,
  bodyClassName = '',
  children,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogOverlay(open, onClose, dialogRef);

  if (!open) return null;

  return renderPortal(
    <div
      className={`anim-fade fixed inset-0 ${zIndexClass} flex items-end sm:items-stretch sm:justify-end backdrop-blur-sm ${backdropClassName}`}
      style={{ backgroundColor: 'var(--backdrop-scrim)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title && !header ? titleId : undefined}
        aria-label={ariaLabel || title || '抽屉面板'}
        data-testid={dataTestId}
        tabIndex={-1}
        className={`anim-drawer popover-surface w-full ${mobileHeight} sm:h-dvh sm:max-h-none ${maxWidth} rounded-t-[28px] sm:rounded-none sm:rounded-l-[24px] flex flex-col overflow-hidden outline-none`}
      >
        {/* Mobile grabber */}
        <div className="flex justify-center pt-2.5 pb-0.5 sm:hidden shrink-0">
          <span className="h-1 w-10 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
        </div>

        {header ? (
          <div
            className="shrink-0 px-5 py-3.5 flex items-center justify-between gap-3"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            {header}
          </div>
        ) : title ? (
          <div
            className="shrink-0 px-5 py-3.5 flex items-center justify-between gap-3"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            <h2 id={titleId} className="text-[16px] font-bold tracking-tight truncate">
              {title}
            </h2>
            <IconButton label="关闭面板" size="sm" onClick={onClose}>
              <X className="h-4 w-4" />
            </IconButton>
          </div>
        ) : null}

        <div className={`flex-1 min-h-0 overflow-y-auto ${bodyClassName}`}>{children}</div>

        {footer && (
          <div
            className="shrink-0 px-5 py-3.5"
            style={{
              borderTop: '1px solid var(--border)',
              backgroundColor: 'var(--surface-raised)',
              paddingBottom: 'calc(0.875rem + env(safe-area-inset-bottom))',
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

// --- Global ToastHost (portaled above all Drawers/Modals, invariant system status colors) ---
export const ToastHost: React.FC = () => {
  const { toasts, dismissToast } = useOverlayNotifications();
  if (!toasts.length) return null;

  const iconMap = {
    success: <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: 'var(--status-success)' }} />,
    danger: <AlertCircle className="h-4 w-4 shrink-0" style={{ color: 'var(--status-danger)' }} />,
    warning: <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: 'var(--status-warning)' }} />,
    info: <Info className="h-4 w-4 shrink-0" style={{ color: 'var(--status-info)' }} />,
  };

  return renderPortal(
    <div className="fixed left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+12px)] md:left-auto md:translate-x-0 md:top-auto md:bottom-6 md:right-6 z-[75] flex flex-col gap-2 max-w-sm w-[calc(100vw-1.5rem)]">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className="anim-pop glass-dock flex items-center gap-3 rounded-2xl px-4 py-3 text-sm"
        >
          {iconMap[t.tone]}
          <span className="flex-1 text-[13px] leading-snug font-medium">{t.message}</span>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            aria-label="关闭提示"
            className="p-1 rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};

// --- Global ConfirmDialog (stacked above Drawers, always uses system danger red!) ---
export const ConfirmDialogHost: React.FC = () => {
  const { confirmState, resolveConfirm } = useOverlayNotifications();
  if (!confirmState) return null;
  return (
    <Modal open onClose={() => resolveConfirm(false)} title={confirmState.title} maxWidth="max-w-md" zIndexClass="z-[65]">
      <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        {confirmState.message}
      </p>
      <div className="mt-6 grid grid-cols-2 sm:flex sm:justify-end gap-2.5">
        <Button variant="secondary" onClick={() => resolveConfirm(false)}>
          {confirmState.cancelLabel || '取消'}
        </Button>
        <Button variant={confirmState.danger ? 'danger' : 'primary'} onClick={() => resolveConfirm(true)}>
          {confirmState.confirmLabel || '确认'}
        </Button>
      </div>
    </Modal>
  );
};

export const Skeleton: React.FC<{ className?: string }> = ({ className = 'h-5 w-full' }) => (
  <div className={`skeleton-shimmer rounded-[10px] ${className}`} />
);

// --- Unified Page Header + Integrated Primary Section Tabs ---
export interface PageTabOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  badge?: string | number;
  badgeTone?: 'accent' | 'neutral';
}

export interface PageHeaderMetric {
  label: string;
  value: React.ReactNode;
  tone?: 'default' | 'up' | 'down' | 'accent';
}

export function PageHeaderCard<T extends string = string>({
  title,
  subtitle,
  badge,
  metrics,
  action,
  tabs,
  activeTab,
  onTabChange,
  tabAriaLabel = '页面视图切换',
  compactMobile = false,
  tabSize = 'md',
}: {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  metrics?: PageHeaderMetric[];
  action?: React.ReactNode;
  tabs?: Array<PageTabOption<T>>;
  activeTab?: T;
  onTabChange?: (val: T) => void;
  tabAriaLabel?: string;
  compactMobile?: boolean;
  tabSize?: 'md' | 'lg';
}) {
  const tabListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!tabListRef.current || activeTab === undefined) return;
    const activeBtn = tabListRef.current.querySelector<HTMLElement>(`[data-page-tab="${activeTab}"]`);
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      activeBtn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  }, [activeTab]);

  const metricColor = (tone?: PageHeaderMetric['tone']): string | undefined => {
    if (tone === 'up') return 'var(--market-up)';
    if (tone === 'down') return 'var(--market-down)';
    if (tone === 'accent') return 'var(--accent)';
    return 'var(--text)';
  };

  return (
    <div className="space-y-2.5 md:space-y-3">
      <section className={compactMobile ? 'hidden md:block space-y-2.5' : 'space-y-2.5'}>
        <div
          className={`${
            compactMobile ? 'hidden md:flex' : 'flex'
          } flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-2 md:pt-0`}
        >
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="editorial-display text-[22px] sm:text-[26px] font-semibold tracking-[-0.02em] leading-tight">
                {title}
              </h1>
              {badge}
            </div>
            {subtitle && (
              <p className="text-[12.5px] leading-relaxed max-w-2xl" style={{ color: 'var(--text-muted)' }}>
                {subtitle}
              </p>
            )}
          </div>
          {action && <div className="flex flex-wrap items-center gap-2 shrink-0">{action}</div>}
        </div>

        {metrics && metrics.length > 0 && (
          <div
            className={`${
              compactMobile ? 'hidden md:flex' : 'grid sm:flex'
            } metric-ribbon grid-cols-2 sm:items-stretch overflow-x-auto no-scrollbar`}
          >
            {metrics.map((m, idx) => (
              <div
                key={m.label}
                className="min-w-0 sm:flex-1 px-3.5 py-2.5 flex flex-col justify-center"
                style={{
                  borderLeft: idx > 0 ? '1px solid var(--border)' : undefined,
                }}
              >
                <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                  {m.label}
                </div>
                <div className="num text-[14px] md:text-[15px] font-semibold mt-0.5 truncate" style={{ color: metricColor(m.tone) }}>
                  {m.value}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {tabs && tabs.length > 0 && activeTab !== undefined && onTabChange && (
        <div
          ref={tabListRef}
          role="tablist"
          aria-label={tabAriaLabel}
          onKeyDown={(e) =>
            handleGroupKeyDown(
              e,
              tabs.map((t) => t.value),
              activeTab,
              onTabChange,
              '[role="tab"]'
            )
          }
          className={`sticky top-[calc(var(--topbar-h)+env(safe-area-inset-top))] md:static z-20 -mx-3 sm:-mx-5 lg:-mx-6 md:mx-0 px-3 sm:px-5 lg:px-6 md:px-0 ${
            tabSize === 'lg' ? 'py-2 md:py-0 gap-1.5 md:gap-1' : 'py-1.5 md:py-0 gap-1'
          } flex items-center overflow-x-auto no-scrollbar md:!bg-transparent md:!backdrop-blur-none`}
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg) 95%, transparent)',
            backdropFilter: 'saturate(140%) blur(16px)',
            WebkitBackdropFilter: 'saturate(140%) blur(16px)',
            borderBottom: '1px solid var(--border)',
          }}
        >
          {tabs.map((t) => {
            const active = activeTab === t.value;
            return (
              <button
                key={t.value}
                type="button"
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                data-page-tab={t.value}
                onClick={() => onTabChange(t.value)}
                className={`press relative inline-flex items-center font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  tabSize === 'lg'
                    ? 'gap-2 md:gap-1.5 h-[42px] md:h-10 px-3.5 md:px-3 text-[14px] md:text-[13px]'
                    : 'gap-1.5 h-8 md:h-9 px-3 text-[12px] md:text-[13px]'
                }`}
                style={
                  active
                    ? {
                        color: 'var(--text)',
                        borderBottom: '2px solid var(--accent)',
                        marginBottom: '-1px',
                      }
                    : {
                        color: 'var(--text-muted)',
                        borderBottom: '2px solid transparent',
                        marginBottom: '-1px',
                      }
                }
              >
                {t.icon && (
                  <span
                    className={`shrink-0 inline-flex items-center ${
                      tabSize === 'lg' ? '[&>svg]:h-4 [&>svg]:w-4 md:[&>svg]:h-3.5 md:[&>svg]:w-3.5' : '[&>svg]:h-3.5 [&>svg]:w-3.5'
                    }`}
                    style={{ color: active ? 'var(--accent)' : undefined }}
                  >
                    {t.icon}
                  </span>
                )}
                <span>{t.label}</span>
                {t.badge !== undefined && (
                  <span
                    className={`num rounded-[6px] font-semibold ${
                      tabSize === 'lg' ? 'px-1.5 text-[11px] md:text-[10.5px] leading-[17px] md:leading-[16px]' : 'px-1.5 text-[10px] leading-[15px]'
                    }`}
                    style={
                      active
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : t.badgeTone === 'accent'
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }
                    }
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
