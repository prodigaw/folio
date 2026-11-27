import React, { useEffect, useId, useRef } from 'react';
import { X, AlertTriangle, CheckCircle2, Info, AlertCircle } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { directionBg, directionColor } from '../../utils/format';

/*
 * Folio "Nova" UI primitives.
 * All colors flow through semantic CSS tokens (see styles/index.css).
 * Market up/down tokens and system status tokens are never mixed.
 */

// --- Button ---
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'market-buy' | 'market-sell' | 'soft';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  loading?: boolean;
  block?: boolean;
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'secondary',
  size = 'md',
  loading = false,
  block = false,
  disabled,
  className = '',
  children,
  ...rest
}) => {
  const sizeCls =
    size === 'xs'
      ? 'h-7 px-2.5 text-xs gap-1 rounded-lg'
      : size === 'sm'
      ? 'h-8 px-3 text-[12.5px] gap-1.5 rounded-[10px]'
      : size === 'lg'
      ? 'h-12 px-5 text-[15px] gap-2 rounded-2xl'
      : 'h-10 px-4 text-sm gap-2 rounded-xl';

  const variantStyle: Record<NonNullable<ButtonProps['variant']>, React.CSSProperties> = {
    primary: {
      backgroundColor: 'var(--accent)',
      color: 'var(--accent-contrast)',
      border: '1px solid transparent',
      boxShadow: '0 6px 18px -8px var(--accent), inset 0 1px 0 rgba(255,255,255,0.18)',
    },
    secondary: {
      backgroundColor: 'var(--surface-subtle)',
      color: 'var(--text)',
      border: '1px solid var(--border)',
    },
    soft: {
      backgroundColor: 'var(--accent-soft)',
      color: 'var(--accent)',
      border: '1px solid transparent',
    },
    ghost: { backgroundColor: 'transparent', color: 'var(--text-secondary)', border: '1px solid transparent' },
    // System danger ALWAYS crimson — completely decoupled from US/CN updown scheme!
    danger: { backgroundColor: 'var(--status-danger)', color: '#ffffff', border: '1px solid transparent' },
    'market-buy': { backgroundColor: 'var(--market-up)', color: '#ffffff', border: '1px solid transparent' },
    'market-sell': { backgroundColor: 'var(--market-down)', color: '#ffffff', border: '1px solid transparent' },
  };

  const hoverCls =
    variant === 'secondary' || variant === 'ghost'
      ? 'hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
      : 'hover:brightness-110';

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
  className?: string;
  dot?: boolean;
  children: React.ReactNode;
}> = ({ tone = 'neutral', className = '', dot = false, children }) => {
  const map: Record<string, React.CSSProperties> = {
    neutral: { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', boxShadow: 'inset 0 0 0 1px var(--border)' },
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
      className={`inline-flex items-center gap-1 rounded-full px-2 py-[3px] text-[11px] font-semibold leading-none whitespace-nowrap ${className}`}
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
      className={`num inline-flex items-center rounded-full px-2 py-[3px] text-xs font-semibold leading-none ${className}`}
      style={{ color: directionColor(value), backgroundColor: directionBg(value) }}
    >
      {text}
    </span>
  );
};

// --- Card ---
export const Card: React.FC<{
  title?: string;
  subtitle?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}> = ({ title, subtitle, action, icon, className = '', bodyClassName = '', children }) => (
  <section className={`card-surface h-full flex flex-col overflow-hidden ${className}`}>
    {(title || action) && (
      <header
        className="shrink-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
        style={{
          paddingInline: 'var(--ws-card-pad)',
          paddingTop: 'var(--ws-card-header-py)',
          paddingBottom: 'calc(var(--ws-card-header-py) * 0.6)',
        }}
      >
        <div className="min-w-0 flex items-center gap-2.5">
          {icon && (
            <span
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px]"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              {icon}
            </span>
          )}
          <div className="min-w-0">
            {title && <h2 className="text-[14px] font-semibold tracking-tight leading-snug truncate">{title}</h2>}
            {subtitle && (
              <p className="text-[11.5px] mt-0.5 leading-snug" style={{ color: 'var(--text-muted)' }}>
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
              paddingTop: title || action ? 'calc(var(--ws-card-pad) * 0.4)' : 'var(--ws-card-pad)',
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
        size === 'xl' ? 'text-[34px] sm:text-[40px] leading-none' : size === 'lg' ? 'text-[24px] leading-tight' : 'text-[18px] leading-tight'
      }`}
      style={{ color: valueColor ?? 'var(--text)' }}
    >
      {value}
    </div>
    {hint && (
      <div className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
        {hint}
      </div>
    )}
  </div>
);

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
  const idx = values.indexOf(activeValue);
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
  options: Array<{ value: T; label: string; badge?: string | number }>;
  value: T;
  onChange: (val: T) => void;
  size?: 'xs' | 'sm';
  block?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={(e) =>
        handleGroupKeyDown(
          e,
          options.map((o) => o.value),
          value,
          onChange,
          '[role="radio"]'
        )
      }
      className={`${block ? 'flex w-full' : 'inline-flex'} max-w-full overflow-x-auto no-scrollbar items-center rounded-full p-[3px] gap-[2px]`}
      style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            tabIndex={active ? 0 : -1}
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            style={
              active
                ? {
                    backgroundColor: 'var(--surface-raised)',
                    color: 'var(--text)',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                  }
                : { color: 'var(--text-muted)' }
            }
            className={`${block ? 'flex-1 justify-center' : ''} inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap transition-all cursor-pointer hover:text-[var(--text)] ${
              size === 'xs' ? 'px-2.5 py-1 text-[11.5px]' : 'px-3.5 py-1.5 text-[12.5px]'
            }`}
          >
            <span>{opt.label}</span>
            {opt.badge !== undefined && (
              <span
                className="num text-[10px] px-1.5 rounded-full leading-[16px]"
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
}> = ({ icon, title, description, action }) => (
  <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
    {icon && (
      <div
        className="mb-4 flex h-14 w-14 items-center justify-center rounded-[18px]"
        style={{
          background: 'linear-gradient(180deg, var(--surface-hover), var(--surface-subtle))',
          color: 'var(--text-secondary)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        {icon}
      </div>
    )}
    <h3 className="text-[15px] font-semibold tracking-tight">{title}</h3>
    {description && (
      <p className="mt-1.5 max-w-sm text-[12.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
        {description}
      </p>
    )}
    {action && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div>}
  </div>
);

// --- Modal (Desktop dialog / Mobile bottom sheet with ARIA label & Focus Trap) ---
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title?: string;
  ariaLabel?: string;
  maxWidth?: string;
  alignTop?: boolean;
  children: React.ReactNode;
}> = ({ open, onClose, title, ariaLabel, maxWidth = 'max-w-lg', alignTop = false, children }) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusInitial = () => {
      const el = dialogRef.current;
      if (!el) return;
      if (el.contains(document.activeElement)) return;
      const first = el.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (first) first.focus();
      else el.focus();
    };
    const raf = window.requestAnimationFrame(focusInitial);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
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
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      if (prevFocused && document.contains(prevFocused)) {
        prevFocused.focus();
      }
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className={`anim-fade fixed inset-0 z-50 flex justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-6 ${
        alignTop ? 'items-start pt-4 sm:pt-[12vh] px-3' : 'items-end sm:items-center'
      }`}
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
        className={`popover-surface w-full ${maxWidth} max-h-[92dvh] overflow-y-auto outline-none ${
          alignTop ? 'rounded-3xl anim-pop' : 'rounded-t-[28px] sm:rounded-3xl anim-sheet'
        }`}
        style={{ paddingBottom: alignTop ? undefined : 'env(safe-area-inset-bottom)' }}
      >
        {!alignTop && (
          <div className="flex justify-center pt-2.5 sm:hidden">
            <span className="h-1 w-10 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
          </div>
        )}
        {title && (
          <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-4 pb-1">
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
        <div className="px-5 sm:px-6 pt-3 pb-5 sm:pb-6">{children}</div>
      </div>
    </div>
  );
};

// --- Global ToastHost (invariant system status colors) ---
export const ToastHost: React.FC = () => {
  const { toasts, dismissToast } = usePreferences();
  if (!toasts.length) return null;

  const iconMap = {
    success: <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: 'var(--status-success)' }} />,
    danger: <AlertCircle className="h-4 w-4 shrink-0" style={{ color: 'var(--status-danger)' }} />,
    warning: <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: 'var(--status-warning)' }} />,
    info: <Info className="h-4 w-4 shrink-0" style={{ color: 'var(--status-info)' }} />,
  };

  return (
    <div className="fixed left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+12px)] md:left-auto md:translate-x-0 md:top-auto md:bottom-6 md:right-6 z-[60] flex flex-col gap-2 max-w-sm w-[calc(100vw-1.5rem)]">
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

// --- Global ConfirmDialog (always uses system danger red, NEVER swaps to green in CN mode!) ---
export const ConfirmDialogHost: React.FC = () => {
  const { confirmState, resolveConfirm } = usePreferences();
  if (!confirmState) return null;
  return (
    <Modal open onClose={() => resolveConfirm(false)} title={confirmState.title} maxWidth="max-w-md">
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
  <div className={`animate-pulse rounded-xl ${className}`} style={{ backgroundColor: 'var(--surface-subtle)' }} />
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
    <>
      <section className={compactMobile ? 'hidden md:block space-y-2 md:space-y-4' : 'space-y-3 md:space-y-4'}>
        <div
          className={`${
            compactMobile ? 'hidden md:flex' : 'flex'
          } flex-col sm:flex-row sm:items-end sm:justify-between gap-2.5 md:gap-3 pt-2.5 md:pt-1`}
        >
          <div className="space-y-1 md:space-y-1.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[22px] sm:text-[28px] font-bold tracking-[-0.02em] leading-tight">{title}</h1>
              {badge}
            </div>
            {subtitle && (
              <p className="text-[12.5px] md:text-[13px] leading-relaxed max-w-2xl" style={{ color: 'var(--text-muted)' }}>
                {subtitle}
              </p>
            )}
          </div>
          {action && <div className="flex flex-wrap items-center gap-2 shrink-0">{action}</div>}
        </div>

        {metrics && metrics.length > 0 && (
          <div
            className={`${
              compactMobile ? 'hidden md:flex' : 'flex'
            } gap-2 overflow-x-auto no-scrollbar -mx-1 px-1`}
          >
            {metrics.map((m) => (
              <div
                key={m.label}
                className="shrink-0 rounded-2xl px-3 md:px-3.5 py-2 md:py-2.5 min-w-[110px] md:min-w-[118px]"
                style={{ backgroundColor: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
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
          className={`sticky top-[calc(var(--topbar-h)+env(safe-area-inset-top))] z-20 -mx-3 sm:-mx-5 lg:-mx-6 px-3 sm:px-5 lg:px-6 ${
            tabSize === 'lg' ? 'py-2.5 gap-2' : 'py-2 gap-1.5'
          } flex items-center overflow-x-auto no-scrollbar`}
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg) 97%, transparent)',
            backdropFilter: 'saturate(150%) blur(16px)',
            WebkitBackdropFilter: 'saturate(150%) blur(16px)',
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
                className={`press relative inline-flex items-center rounded-full font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  tabSize === 'lg'
                    ? 'gap-2 h-[42px] px-4 text-[14px] md:text-[14.5px]'
                    : 'gap-1.5 h-8 md:h-9 px-3 md:px-3.5 text-[12px] md:text-[13px]'
                }`}
                style={
                  active
                    ? { backgroundColor: 'var(--text)', color: 'var(--bg)' }
                    : {
                        color: 'var(--text-secondary)',
                        backgroundColor: 'var(--surface)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }
                }
              >
                {t.icon && (
                  <span
                    className={`shrink-0 inline-flex items-center ${
                      tabSize === 'lg' ? '[&>svg]:h-4 [&>svg]:w-4' : '[&>svg]:h-3.5 [&>svg]:w-3.5'
                    }`}
                  >
                    {t.icon}
                  </span>
                )}
                <span>{t.label}</span>
                {t.badge !== undefined && (
                  <span
                    className={`num rounded-full font-bold ${
                      tabSize === 'lg' ? 'px-2 text-[11.5px] leading-[19px]' : 'px-1.5 text-[10px] leading-[16px]'
                    }`}
                    style={
                      active
                        ? { backgroundColor: 'color-mix(in srgb, var(--bg) 18%, transparent)', color: 'var(--bg)' }
                        : t.badgeTone === 'accent'
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : { backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }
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
    </>
  );
}
