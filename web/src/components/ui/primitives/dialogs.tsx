import React, { useId, useRef } from 'react';
import { X, AlertTriangle, CheckCircle2, Info, AlertCircle } from 'lucide-react';
import { useOverlayNotifications } from '../../../context/PreferencesContext';
import { renderPortal, useDialogOverlay } from './overlayCore';
import { Button, IconButton } from './actions';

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
              className="press inline-flex h-8 w-8 items-center justify-center rounded-full cursor-pointer bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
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
        aria-label={title && !header ? undefined : ariaLabel || title || '抽屉面板'}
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

  const iconMap = {
    success: <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: 'var(--status-success)' }} />,
    danger: <AlertCircle className="h-4 w-4 shrink-0" style={{ color: 'var(--status-danger)' }} />,
    warning: <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: 'var(--status-warning)' }} />,
    info: <Info className="h-4 w-4 shrink-0" style={{ color: 'var(--status-info)' }} />,
  };

  const toneAccent = {
    success: { color: 'var(--status-success)', bg: 'var(--status-success-soft)' },
    danger: { color: 'var(--status-danger)', bg: 'var(--status-danger-soft)' },
    warning: { color: 'var(--status-warning)', bg: 'var(--status-warning-soft)' },
    info: { color: 'var(--status-info)', bg: 'var(--status-info-soft)' },
  };

  return renderPortal(
    <div
      aria-live="polite"
      aria-atomic="false"
      className={`fixed left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+12px)] md:left-auto md:translate-x-0 md:top-auto md:bottom-6 md:right-6 z-[75] flex flex-col gap-2 max-w-sm w-[calc(100vw-1.5rem)] ${
        toasts.length === 0 ? 'pointer-events-none' : ''
      }`}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.tone === 'danger' ? 'alert' : 'status'}
          className="anim-pop glass-dock relative overflow-hidden flex items-center gap-3 rounded-2xl pl-4 pr-3 py-3 text-sm"
        >
          <span
            aria-hidden="true"
            className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full"
            style={{ backgroundColor: toneAccent[t.tone].color }}
          />
          <span
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl"
            style={{ backgroundColor: toneAccent[t.tone].bg }}
          >
            {iconMap[t.tone]}
          </span>
          <span className="flex-1 text-[13px] leading-snug font-medium">{t.message}</span>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            aria-label="关闭提示"
            className="p-1 rounded-full cursor-pointer hover:bg-[var(--surface-hover)] transition-colors"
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
      <div className="flex items-start gap-3">
        {confirmState.danger && (
          <span
            className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
            style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
          >
            <AlertTriangle className="h-4.5 w-4.5" />
          </span>
        )}
        <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          {confirmState.message}
        </p>
      </div>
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
