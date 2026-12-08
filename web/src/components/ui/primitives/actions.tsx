import React, { useEffect, useRef, useState } from 'react';
import { directionBg, directionColor } from '../../../utils/format';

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
      boxShadow: 'var(--shadow-cta)',
    },
    secondary: {
      backgroundColor: 'var(--surface)',
      color: 'var(--text)',
      border: '1px solid var(--border)',
      boxShadow: 'var(--shadow-control)',
    },
    soft: {
      backgroundColor: 'var(--accent-soft)',
      color: 'var(--accent)',
      border: '1px solid color-mix(in srgb, var(--accent) 22%, transparent)',
    },
    ghost: { backgroundColor: 'transparent', color: 'var(--text-secondary)', border: '1px solid transparent' },
    // System danger ALWAYS crimson — completely decoupled from US/CN updown scheme!
    danger: {
      backgroundColor: 'var(--status-danger)',
      color: 'var(--status-danger-contrast, #ffffff)',
      border: '1px solid transparent',
      boxShadow: 'var(--shadow-control)',
    },
    'market-buy': {
      backgroundColor: 'var(--market-up)',
      color: 'var(--market-up-contrast, #ffffff)',
      border: '1px solid transparent',
      boxShadow: 'var(--shadow-control)',
    },
    'market-sell': {
      backgroundColor: 'var(--market-down)',
      color: 'var(--market-down-contrast, #ffffff)',
      border: '1px solid transparent',
      boxShadow: 'var(--shadow-control)',
    },
  };

  const hoverCls =
    variant === 'secondary' || variant === 'ghost'
      ? 'hover:bg-[var(--surface-hover)] hover:text-[var(--text)] hover:border-[var(--border-strong)]'
      : variant === 'soft'
      ? 'hover:border-[var(--accent-border)] hover:brightness-105'
      : 'hover:opacity-92';

  return (
    <button
      {...rest}
      disabled={disabled || loading}
      style={{ ...variantStyle[variant], ...rest.style }}
      className={`press inline-flex items-center justify-center font-semibold tracking-tight select-none cursor-pointer whitespace-nowrap transition-[transform,opacity,filter,background-color,color,border-color,box-shadow] disabled:opacity-40 disabled:saturate-50 disabled:cursor-not-allowed disabled:active:scale-100 ${hoverCls} ${sizeCls} ${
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
    accent: {
      backgroundColor: 'var(--accent-soft)',
      color: 'var(--accent)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent)',
    },
    info: {
      backgroundColor: 'var(--status-info-soft)',
      color: 'var(--status-info)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-info) 18%, transparent)',
    },
    success: {
      backgroundColor: 'var(--status-success-soft)',
      color: 'var(--status-success)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-success) 20%, transparent)',
    },
    warning: {
      backgroundColor: 'var(--status-warning-soft)',
      color: 'var(--status-warning)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-warning) 20%, transparent)',
    },
    danger: {
      backgroundColor: 'var(--status-danger-soft)',
      color: 'var(--status-danger)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-danger) 20%, transparent)',
    },
    up: {
      backgroundColor: 'var(--market-up-soft)',
      color: 'var(--market-up)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--market-up) 18%, transparent)',
    },
    down: {
      backgroundColor: 'var(--market-down-soft)',
      color: 'var(--market-down)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--market-down) 18%, transparent)',
    },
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
      style={{
        color: directionColor(value),
        backgroundColor: directionBg(value),
        boxShadow: 'inset 0 0 0 1px color-mix(in srgb, currentColor 13%, transparent)',
      }}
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
