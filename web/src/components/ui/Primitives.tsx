import React, { useEffect } from 'react';
import { X, AlertTriangle, CheckCircle2, Info, AlertCircle } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { directionBg, directionColor } from '../../utils/format';

// --- Button ---
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'market-buy' | 'market-sell';
  size?: 'xs' | 'sm' | 'md';
  loading?: boolean;
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'secondary',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  ...rest
}) => {
  const sizeCls =
    size === 'xs'
      ? 'h-7 px-2.5 text-xs gap-1 rounded-lg'
      : size === 'sm'
      ? 'h-8 px-3 text-xs gap-1.5 rounded-lg'
      : 'h-9 px-3.5 text-sm gap-2 rounded-xl';

  const variantStyle: Record<NonNullable<ButtonProps['variant']>, React.CSSProperties> = {
    primary: { backgroundColor: 'var(--accent)', color: '#ffffff', border: '1px solid transparent' },
    secondary: { backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border-strong)' },
    ghost: { backgroundColor: 'transparent', color: 'var(--text-secondary)', border: '1px solid transparent' },
    // System danger ALWAYS crimson — completely decoupled from US/CN updown scheme!
    danger: { backgroundColor: 'var(--status-danger)', color: '#ffffff', border: '1px solid transparent' },
    'market-buy': { backgroundColor: 'var(--market-up)', color: '#ffffff', border: '1px solid transparent' },
    'market-sell': { backgroundColor: 'var(--market-down)', color: '#ffffff', border: '1px solid transparent' },
  };

  return (
    <button
      {...rest}
      disabled={disabled || loading}
      style={{ ...variantStyle[variant], ...rest.style }}
      className={`inline-flex items-center justify-center font-medium transition-opacity select-none cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:opacity-90 active:scale-[0.99] ${sizeCls} ${className}`}
    >
      {loading && (
        <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
      )}
      {children}
    </button>
  );
};

// --- StatusBadge (strictly uses invariant system status tokens) ---
export const Badge: React.FC<{
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'up' | 'down';
  className?: string;
  children: React.ReactNode;
}> = ({ tone = 'neutral', className = '', children }) => {
  const map: Record<string, React.CSSProperties> = {
    neutral: { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' },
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
      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap ${className}`}
    >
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
      <span className={`num font-medium ${className}`} style={{ color: directionColor(value) }}>
        {text}
      </span>
    );
  }
  return (
    <span
      className={`num inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ${className}`}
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
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}> = ({ title, subtitle, action, className = '', bodyClassName = '', children }) => (
  <section className={`card-surface h-full flex flex-col overflow-hidden ${className}`}>
    {(title || action) && (
      <header
        className="shrink-0 flex flex-wrap items-center justify-between gap-2"
        style={{
          borderBottom: '1px solid var(--border)',
          paddingInline: 'var(--ws-card-pad)',
          paddingBlock: 'var(--ws-card-header-py)',
        }}
      >
        <div className="min-w-0">
          {title && <h2 className="text-[13.5px] font-semibold tracking-tight leading-snug">{title}</h2>}
          {subtitle && (
            <p className="text-[11px] mt-0.5 leading-snug line-clamp-1" style={{ color: 'var(--text-muted)' }}>
              {subtitle}
            </p>
          )}
        </div>
        {action && <div className="flex flex-wrap items-center gap-1.5 shrink-0">{action}</div>}
      </header>
    )}
    <div
      style={bodyClassName ? undefined : { padding: 'var(--ws-card-pad)' }}
      className={`flex-1 min-h-0 overflow-y-auto ${bodyClassName}`}
    >
      {children}
    </div>
  </section>
);

// --- Segmented Control ---
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = 'sm',
}: {
  options: Array<{ value: T; label: string; badge?: string | number }>;
  value: T;
  onChange: (val: T) => void;
  size?: 'xs' | 'sm';
}) {
  return (
    <div
      role="tablist"
      className="inline-flex max-w-full overflow-x-auto no-scrollbar items-center rounded-xl p-0.5"
      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            style={
              active
                ? { backgroundColor: 'var(--surface)', color: 'var(--text)', boxShadow: '0 1px 2px rgba(0,0,0,0.06)' }
                : { color: 'var(--text-secondary)' }
            }
            className={`inline-flex items-center gap-1.5 rounded-[9px] font-medium whitespace-nowrap transition-all cursor-pointer ${
              size === 'xs' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-xs sm:text-[13px]'
            }`}
          >
            <span>{opt.label}</span>
            {opt.badge !== undefined && (
              <span
                className="num text-[10px] px-1.5 py-0.2 rounded-full"
                style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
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
    style={{ backgroundColor: checked ? 'var(--accent)' : 'var(--border-strong)' }}
    className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
  >
    <span
      className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition-transform ${
        checked ? 'translate-x-5.5' : 'translate-x-1'
      }`}
    />
  </button>
);

// --- EmptyState (guarantees action prop renders cleanly — fixing legacy OrdersPanel slot bug!) ---
export const EmptyState: React.FC<{
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}> = ({ icon, title, description, action }) => (
  <div className="flex flex-col items-center justify-center py-10 px-4 text-center">
    {icon && (
      <div
        className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl"
        style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
      >
        {icon}
      </div>
    )}
    <h3 className="text-sm font-semibold">{title}</h3>
    {description && (
      <p className="mt-1 max-w-md text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
        {description}
      </p>
    )}
    {action && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div>}
  </div>
);

// --- Modal (Desktop dialog / Mobile bottom sheet) ---
export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title?: string;
  maxWidth?: string;
  alignTop?: boolean;
  children: React.ReactNode;
}> = ({ open, onClose, title, maxWidth = 'max-w-lg', alignTop = false, children }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-4 ${
        alignTop ? 'items-start pt-4 sm:pt-16 px-3' : 'items-end sm:items-center'
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={`popover-surface w-full ${maxWidth} max-h-[92dvh] overflow-y-auto ${
          alignTop ? 'rounded-2xl' : 'rounded-t-2xl sm:rounded-2xl'
        }`}
      >
        {!alignTop && (
          <div className="flex justify-center pt-2 sm:hidden">
            <span className="h-1 w-10 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
          </div>
        )}
        {title && (
          <div
            className="flex items-center justify-between px-5 py-3.5"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            <h3 className="text-base font-semibold tracking-tight">{title}</h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="rounded-lg p-1.5 cursor-pointer hover:opacity-80"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="p-5">{children}</div>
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
    <div className="fixed bottom-20 right-4 z-[60] flex flex-col gap-2 sm:bottom-5 max-w-sm w-[calc(100vw-2rem)]">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className="popover-surface flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm"
        >
          {iconMap[t.tone]}
          <span className="flex-1 text-xs sm:text-sm leading-snug">{t.message}</span>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            className="p-0.5 cursor-pointer"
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
      <div className="mt-5 flex items-center justify-end gap-2.5">
        <Button variant="secondary" onClick={() => resolveConfirm(false)}>
          {confirmState.cancelLabel || '取消'}
        </Button>
        <Button
          variant={confirmState.danger ? 'danger' : 'primary'}
          onClick={() => resolveConfirm(true)}
        >
          {confirmState.confirmLabel || '确认'}
        </Button>
      </div>
    </Modal>
  );
};

export const Skeleton: React.FC<{ className?: string }> = ({ className = 'h-5 w-full' }) => (
  <div className={`animate-pulse rounded-lg ${className}`} style={{ backgroundColor: 'var(--surface-subtle)' }} />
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
}) {
  const metricColor = (tone?: PageHeaderMetric['tone']): string | undefined => {
    if (tone === 'up') return 'var(--market-up)';
    if (tone === 'down') return 'var(--market-down)';
    if (tone === 'accent') return 'var(--accent)';
    return 'var(--text)';
  };

  return (
    <section className="card-surface overflow-hidden">
      <div
        className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 sm:gap-3"
        style={{ padding: 'var(--ws-card-pad)' }}
      >
        <div className="space-y-1.5 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-base sm:text-lg font-bold tracking-tight leading-snug">{title}</h1>
            {badge}
          </div>
          {subtitle && (
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {subtitle}
            </p>
          )}
          {metrics && metrics.length > 0 && (
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5 text-[11.5px] num">
              {metrics.map((m) => (
                <span key={m.label} className="inline-flex items-baseline gap-1.5 min-w-0">
                  <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>{m.label}</span>
                  <strong className="truncate" style={{ color: metricColor(m.tone) }}>{m.value}</strong>
                </span>
              ))}
            </div>
          )}
        </div>
        {action && <div className="flex flex-wrap items-center gap-2 shrink-0">{action}</div>}
      </div>

      {tabs && tabs.length > 0 && activeTab !== undefined && onTabChange && (
        <div
          role="tablist"
          aria-label={tabAriaLabel}
          className="flex items-center gap-1 overflow-x-auto no-scrollbar px-3 sm:px-4"
          style={{ borderTop: '1px solid var(--border)', backgroundColor: 'var(--surface)' }}
        >
          {tabs.map((t) => {
            const active = activeTab === t.value;
            return (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={active}
                data-page-tab={t.value}
                onClick={() => onTabChange(t.value)}
                className="relative inline-flex items-center gap-1.5 px-3 py-2.5 text-xs sm:text-[13px] font-medium whitespace-nowrap cursor-pointer transition-colors hover:text-[var(--text)]"
                style={{
                  color: active ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {t.icon && <span className="shrink-0 inline-flex items-center">{t.icon}</span>}
                <span>{t.label}</span>
                {t.badge !== undefined && (
                  <span
                    className="num rounded-full px-1.5 py-0.2 text-[10px] font-semibold"
                    style={
                      t.badgeTone === 'accent'
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }
                    }
                  >
                    {t.badge}
                  </span>
                )}
                {active && (
                  <span
                    className="absolute bottom-0 left-2 right-2 h-[2px] rounded-t-full"
                    style={{ backgroundColor: 'var(--accent)' }}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
