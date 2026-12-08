import React, { useEffect, useRef } from 'react';
import { AlertTriangle, Info, AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from './actions';
import { handleGroupKeyDown } from './controls';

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
            {metrics.map((m, idx) => {
              const isOddMobileLast = metrics.length % 2 === 1 && idx === metrics.length - 1;
              const borderCls = [
                idx >= 2 ? 'border-t sm:border-t-0' : '',
                isOddMobileLast
                  ? 'col-span-2 sm:col-span-1 sm:border-l'
                  : idx % 2 === 1
                  ? 'border-l'
                  : idx > 0
                  ? 'sm:border-l'
                  : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <div
                  key={m.label}
                  className={`min-w-0 sm:flex-1 px-3.5 py-2.5 flex flex-col justify-center ${borderCls}`}
                >
                  <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                    {m.label}
                  </div>
                  <div className="num text-[14px] md:text-[15px] font-semibold mt-0.5 truncate" style={{ color: metricColor(m.tone) }}>
                    {m.value}
                  </div>
                </div>
              );
            })}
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
                className={`press relative inline-flex items-center font-semibold whitespace-nowrap cursor-pointer transition-colors rounded-t-[8px] ${
                  active ? '' : 'hover:text-[var(--text)] hover:bg-[color-mix(in_srgb,var(--surface-subtle)_55%,transparent)]'
                } ${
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
