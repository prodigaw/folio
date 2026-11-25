import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  compact?: boolean;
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

    if (this.props.compact) {
      return (
        <div
          className="card-surface p-4 flex flex-col items-start justify-between gap-2 text-xs"
          style={{ borderColor: 'var(--status-danger)' }}
        >
          <div className="flex items-center gap-2 font-semibold" style={{ color: 'var(--status-danger)' }}>
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{this.props.title ? `${this.props.title} 渲染异常` : '组件渲染异常'}</span>
          </div>
          <p className="text-[11px] break-all" style={{ color: 'var(--text-muted)' }}>
            {this.state.message}
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text)' }}
          >
            <RotateCcw className="h-3 w-3" /> 重新渲染
          </button>
        </div>
      );
    }

    return (
      <div
        className="min-h-dvh flex items-center justify-center p-6"
        style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
      >
        <div className="card-surface max-w-md w-full p-6 space-y-4">
          <div className="flex items-center gap-2.5 font-bold text-base" style={{ color: 'var(--status-danger)' }}>
            <AlertTriangle className="h-5 w-5" />
            <span>工作台页面遇到意外错误</span>
          </div>
          <p className="text-xs leading-relaxed break-all" style={{ color: 'var(--text-secondary)' }}>
            {this.state.message}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <RotateCcw className="h-3.5 w-3.5" /> 重试恢复
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text)' }}
            >
              刷新整个页面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
