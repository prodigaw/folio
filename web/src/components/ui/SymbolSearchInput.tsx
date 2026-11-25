import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { api } from '../../api/client';
import type { AggregatedPosition, SymbolSearchItem } from '../../types/api';
import { directionColor, fmtPct, fmtPrice } from '../../utils/format';
import { isValidTickerSyntax, localPositionSearch } from '../../utils/fuzzySearch';
import { Badge } from './Primitives';

export interface SymbolSearchInputProps {
  /** Current text value (controlled) or leave empty for action-jump mode */
  value: string;
  onChange: (val: string) => void;
  /** Called when user picks a suggestion or presses Enter on a matched symbol */
  onSelect: (symbol: string, item?: SymbolSearchItem) => void;
  positions?: AggregatedPosition[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  size?: 'sm' | 'md';
  showSearchIcon?: boolean;
  /** If true, keeps the input synced with selected symbol; if false (jump box), caller may clear value in onSelect */
  alignRight?: boolean;
}

export const SymbolSearchInput: React.FC<SymbolSearchInputProps> = ({
  value,
  onChange,
  onSelect,
  positions = [],
  placeholder = '代码 / 中文名 / 拼音（如 爱奇艺）',
  disabled = false,
  className = '',
  inputClassName = '',
  size = 'sm',
  showSearchIcon = true,
  alignRight = false,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteItems, setRemoteItems] = useState<SymbolSearchItem[]>([]);
  const [loading, setLoading] = useState(false);

  // Close dropdown on outside click
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  // Debounced server fuzzy + Chinese search (/api/v1/search)
  useEffect(() => {
    if (!open || disabled) return;
    const q = value.trim();
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void api
        .searchSymbols(q, 10)
        .then((res) => {
          if (!cancelled) setRemoteItems(res.items ?? []);
        })
        .catch(() => {
          if (!cancelled) setRemoteItems([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, q ? 160 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [value, open, disabled]);

  const items = useMemo<SymbolSearchItem[]>(() => {
    const q = value.trim();
    const local = localPositionSearch(positions, q, 6);
    const merged = new Map<string, SymbolSearchItem>();
    for (const it of local) merged.set(it.symbol, it);
    for (const it of remoteItems) {
      const prev = merged.get(it.symbol);
      if (!prev) {
        merged.set(it.symbol, it);
      } else {
        merged.set(it.symbol, {
          ...prev,
          cn_name: prev.cn_name || it.cn_name,
          name: prev.name || it.name,
          exchange: prev.exchange || it.exchange,
          score: Math.max(prev.score, it.score),
        });
      }
    }
    const arr = Array.from(merged.values()).sort(
      (a, b) => b.score - a.score || (b.in_portfolio ? 1 : 0) - (a.in_portfolio ? 1 : 0) || a.symbol.localeCompare(b.symbol)
    );
    return arr.slice(0, 10);
  }, [value, positions, remoteItems]);

  useEffect(() => {
    setActiveIdx(0);
  }, [value, items.length]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIdx, open]);

  const commitPick = (sym: string, item?: SymbolSearchItem) => {
    setOpen(false);
    onSelect(sym.toUpperCase(), item);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) setOpen(true);
      else if (items.length > 0) setActiveIdx((i) => (i + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length > 0) setActiveIdx((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'Enter') {
      const trimmed = value.trim();
      if (!trimmed) return;
      if (open && items[activeIdx]) {
        e.preventDefault();
        commitPick(items[activeIdx].symbol, items[activeIdx]);
      } else if (isValidTickerSyntax(trimmed)) {
        e.preventDefault();
        commitPick(trimmed.toUpperCase());
      } else if (items.length > 0) {
        e.preventDefault();
        commitPick(items[0].symbol, items[0]);
      }
    }
  };

  const sizeCls = size === 'md' ? 'h-10 rounded-xl text-[13.5px]' : 'h-9 rounded-xl text-[13px]';

  return (
    <div ref={wrapRef} className={`relative ${className}`}>
      <div className="relative">
        {showSearchIcon && (
          <Search
            className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none transition-colors"
            style={{ color: focused ? 'var(--accent)' : 'var(--text-muted)' }}
          />
        )}
        <input
          type="text"
          disabled={disabled}
          value={value}
          onFocus={() => {
            setFocused(true);
            setOpen(true);
          }}
          onBlur={() => setFocused(false)}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onChange={(e) => {
            onChange(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          autoComplete="off"
          className={`w-full ${sizeCls} ${showSearchIcon ? 'pl-9' : 'px-3.5'} pr-8 outline-none transition-[border-color,box-shadow,background-color] disabled:opacity-50 disabled:cursor-not-allowed ${inputClassName}`}
          style={{
            backgroundColor: 'var(--surface-inset)',
            border: `1px solid ${focused ? 'var(--accent)' : 'var(--border)'}`,
            boxShadow: focused ? '0 0 0 3px var(--accent-soft)' : 'none',
            color: 'var(--text)',
          }}
        />
        {loading && open ? (
          <Loader2
            className="h-3.5 w-3.5 animate-spin absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--accent)' }}
          />
        ) : value && !disabled && open ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label="清空输入"
            onMouseDown={(e) => {
              e.preventDefault();
              onChange('');
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-3 w-3" />
          </button>
        ) : null}
      </div>

      {open && !disabled && (
        <div
          className={`anim-pop popover-surface absolute z-50 mt-1.5 w-80 sm:w-[348px] max-w-[calc(100vw-1.5rem)] rounded-2xl overflow-hidden ${
            alignRight ? 'right-0' : 'left-0'
          }`}
        >
          <div ref={listRef} className="max-h-76 overflow-y-auto p-1.5 space-y-0.5">
            {items.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                {loading ? '正在检索美股与中文名称…' : value.trim() ? '未找到匹配的美股或 ETF' : '输入代码、中文名或拼音搜索'}
              </div>
            ) : (
              items.map((it, idx) => {
                const active = idx === activeIdx;
                return (
                  <button
                    key={it.symbol}
                    type="button"
                    data-idx={idx}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitPick(it.symbol, it);
                    }}
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--surface-hover)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                        : undefined
                    }
                    className="w-full flex items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 min-h-[44px] text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="num inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold tracking-tight"
                        style={{
                          backgroundColor: it.in_portfolio ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                          color: it.in_portfolio ? 'var(--accent)' : 'var(--text-secondary)',
                        }}
                      >
                        {it.symbol.slice(0, 4)}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="num text-[13px] font-bold tracking-tight">{it.symbol}</span>
                          {it.cn_name && (
                            <span className="text-[12.5px] font-medium truncate" style={{ color: 'var(--text)' }}>
                              {it.cn_name}
                            </span>
                          )}
                          {it.asset_type === 'ETF' && <Badge tone="info">ETF</Badge>}
                          {it.in_portfolio && <Badge tone="accent">持仓</Badge>}
                        </div>
                        {it.name && it.name !== it.cn_name && (
                          <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {it.name}
                            {it.exchange ? ` · ${it.exchange}` : ''}
                          </div>
                        )}
                      </div>
                    </div>
                    {it.last_price != null && (
                      <div className="text-right shrink-0 num">
                        <div className="text-[13px] font-semibold leading-tight">{fmtPrice(it.last_price)}</div>
                        {it.day_change_pct != null && (
                          <div
                            className="text-[11.5px] font-semibold mt-0.5 leading-tight"
                            style={{ color: directionColor(it.day_change_pct) }}
                          >
                            {fmtPct(it.day_change_pct)}
                          </div>
                        )}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
          <div
            className="px-3 py-1.5 text-[11px] flex items-center justify-between"
            style={{ borderTop: '1px solid var(--border)', color: 'var(--text-muted)', backgroundColor: 'var(--surface-subtle)' }}
          >
            <span>支持中文 / 拼音 / 容错模糊匹配</span>
            <span className="num inline-flex items-center gap-1">
              <kbd className="rounded px-1 py-0.5 text-[10px]" style={{ backgroundColor: 'var(--surface-hover)' }}>
                ↑↓
              </kbd>
              <kbd className="rounded px-1 py-0.5 text-[10px]" style={{ backgroundColor: 'var(--surface-hover)' }}>
                ↵
              </kbd>
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
