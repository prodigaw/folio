import React, { useState } from 'react';
import { Check, Sparkles } from 'lucide-react';
import { api, ApiError } from '../../api/client';
import { useOptionalToast } from '../../context/PreferencesContext';
import { Button } from './Primitives';

/**
 * Lightweight 1-click "Export Markdown to AI" button (Meridian + Atelier synergy).
 * Defaults to fetching the portfolio Markdown snapshot; accepts a custom generator
 * for symbol-specific research briefs.
 */
export const CopyAiMarkdownButton: React.FC<{
  label?: string;
  compact?: boolean;
  buildMarkdown?: () => string | Promise<string>;
  className?: string;
}> = ({ label = '导出 AI 简报', compact = false, buildMarkdown, className = '' }) => {
  const toast = useOptionalToast();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const md = buildMarkdown ? await buildMarkdown() : (await api.aiMarkdownSnapshot()).markdown;
      if (!md || !md.trim()) {
        toast?.('暂无可导出的 Markdown 快照', 'warning');
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(md);
      } else {
        const ta = document.createElement('textarea');
        ta.value = md;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      toast?.('已复制 Markdown 简报，可直接粘贴给 Claude / ChatGPT / DeepSeek', 'success');
      window.setTimeout(() => setCopied(false), 2200);
    } catch (err) {
      toast?.(err instanceof ApiError ? err.message : '复制 AI 简报失败', 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      type="button"
      variant="secondary"
      size={compact ? 'xs' : 'sm'}
      loading={busy}
      onClick={() => void handleCopy()}
      title="复制结构化 Markdown 上下文给 AI 助手"
      className={className}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5" style={{ color: 'var(--status-success)' }} />
      ) : (
        <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
      )}
      <span>{copied ? '已复制' : label}</span>
    </Button>
  );
};
