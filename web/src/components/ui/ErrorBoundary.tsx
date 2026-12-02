import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from './Primitives';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  compact?: boolean;
  resetKeys?: unknown[];
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '组件渲染发生未预期错误',
    };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (!this.state.hasError) return;
    const prevKeys = prevProps.resetKeys ?? [];
    const nextKeys = this.props.resetKeys ?? [];
    if (prevKeys.length !== nextKeys.length || nextKeys.some((k, i) => !Object.is(k, prevKeys[i]))) {
      this.setState({ hasError: false, message: '' });
    }
  }

  componentDidCatch(error: Error) {
    if (typeof console !== 'undefined') {
      console.error('[Folio ErrorBoundary]', error);
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    // System status colors ONLY (--status-danger) — strictly decoupled from market up/down scheme
    if (this.props.compact) {
      return (
        <div
          role="alert"
          className="card-surface p-4 sm:p-5 flex flex-col items-start justify-between gap-3 text-xs"
          style={{
            background:
              'radial-gradient(120% 140% at 0% 0%, var(--status-danger-soft), transparent 60%), var(--surface)',
            boxShadow: 'inset 0 0 0 1px var(--status-danger-soft), var(--shadow-card)',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0 w-full">
            <span
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
              style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
            >
              <AlertTriangle className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold tracking-tight truncate" style={{ color: 'var(--status-danger)' }}>
                {this.props.title ? `${this.props.title} 渲染异常` : '组件渲染异常'}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                已隔离单个模块故障，不影响工作台其余功能
              </div>
            </div>
          </div>

          <div
            className="mono w-full rounded-xl px-3 py-2 text-[11.5px] leading-relaxed break-all"
            style={{
              backgroundColor: 'var(--surface-inset)',
              color: 'var(--text-secondary)',
              boxShadow: 'inset 0 0 0 1px var(--border)',
            }}
          >
            {this.state.message}
          </div>

          <Button type="button" variant="secondary" size="sm" onClick={this.handleRetry}>
            <RotateCcw className="h-3.5 w-3.5" /> 重新渲染
          </Button>
        </div>
      );
    }

    return (
      <div
        role="alert"
        className="min-h-dvh flex items-center justify-center p-4 sm:p-6"
        style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
      >
        <div
          className="anim-pop card-surface max-w-md w-full p-6 sm:p-7 space-y-5"
          style={{
            background:
              'radial-gradient(130% 120% at 0% 0%, var(--status-danger-soft), transparent 58%), var(--surface)',
          }}
        >
          <div className="flex items-start gap-3.5">
            <span
              className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl"
              style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
            >
              <AlertTriangle className="h-6 w-6" />
            </span>
            <div className="min-w-0 pt-0.5">
              <div className="eyebrow">SYSTEM RECOVERY</div>
              <h2 className="mt-1 text-[18px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                工作台页面遇到意外错误
              </h2>
            </div>
          </div>

          <div
            className="mono rounded-2xl p-3.5 text-xs leading-relaxed break-all"
            style={{
              backgroundColor: 'var(--surface-inset)',
              color: 'var(--text-secondary)',
              boxShadow: 'inset 0 0 0 1px var(--border)',
            }}
          >
            {this.state.message}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <Button type="button" variant="primary" size="md" onClick={this.handleRetry}>
              <RotateCcw className="h-4 w-4" /> 重试恢复
            </Button>
            <Button type="button" variant="secondary" size="md" onClick={() => window.location.reload()}>
              <RefreshCw className="h-4 w-4" /> 刷新整个页面
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
