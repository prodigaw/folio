import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { api } from '../../api/client';
import type { AggregatedPosition, SymbolSearchItem } from '../../types/api';
import { fmtPct, fmtPrice } from '../../utils/format';
import { isValidTickerSyntax, localPositionSearch } from '../../utils/fuzzySearch';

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
  const composingRef = useRef(false);
  const [open, setOpen] = useState(false);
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

  const hClass = size === 'md' ? 'h-9 rounded-xl' : 'h-8 rounded-lg';

  return (
    <div ref={wrapRef} className={`relative ${className}`}>
      <div className="relative">
        {showSearchIcon && (
          <Search
            className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--text-muted)' }}
          />
        )}
        <input
          type="text"
          disabled={disabled}
          value={value}
          onFocus={() => setOpen(true)}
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
          className={`w-full ${hClass} ${showSearchIcon ? 'pl-8' : 'px-3'} pr-7 text-xs outline-none ${inputClassName}`}
          style={{
            backgroundColor: size === 'md' ? 'var(--surface-subtle)' : 'var(--surface)',
            border: '1px solid var(--border-strong)',
          }}
        />
        {loading && open && (
          <Loader2
            className="h-3.5 w-3.5 animate-spin absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--text-muted)' }}
          />
        )}
      </div>

      {open && !disabled && (
        <div
          className={`absolute z-40 mt-1 w-72 sm:w-80 max-w-[90vw] rounded-xl shadow-xl overflow-hidden ${
            alignRight ? 'right-0' : 'left-0'
          }`}
          style={{
            backgroundColor: 'var(--surface)',
            border: '1px solid var(--border-strong)',
          }}
        >
          <div className="max-h-72 overflow-y-auto p-1">
            {items.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {loading ? '正在检索美股与中文名称…' : value.trim() ? '未找到匹配的美股或 ETF' : '输入代码、中文名或拼音搜索'}
              </div>
            ) : (
              items.map((it, idx) => {
                const active = idx === activeIdx;
                return (
                  <button
                    key={it.symbol}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitPick(it.symbol, it);
                    }}
                    style={active ? { backgroundColor: 'var(--surface-hover)' } : undefined}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left cursor-pointer transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="num text-xs font-bold">{it.symbol}</span>
                        {it.cn_name && (
                          <span className="text-xs font-medium truncate">{it.cn_name}</span>
                        )}
                        {it.asset_type === 'ETF' && (
                          <span
                            className="rounded px-1 py-0.5 text-[9px] font-semibold"
                            style={{ backgroundColor: 'var(--status-info-soft)', color: 'var(--status-info)' }}
                          >
                            ETF
                          </span>
                        )}
                        {it.in_portfolio && (
                          <span
                            className="rounded px-1 py-0.5 text-[9px] font-semibold"
                            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                          >
                            持仓
                          </span>
                        )}
                      </div>
                      {it.name && it.name !== it.cn_name && (
                        <div className="text-[10px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {it.name}
                          {it.exchange ? ` · ${it.exchange}` : ''}
                        </div>
                      )}
                    </div>
                    {it.last_price != null && (
                      <div className="text-right shrink-0 num text-[11px]">
                        <div className="font-semibold">{fmtPrice(it.last_price)}</div>
                        {it.day_change_pct != null && (
                          <div
                            style={{
                              color: it.day_change_pct >= 0 ? 'var(--market-up)' : 'var(--market-down)',
                            }}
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
            className="px-2.5 py-1 text-[10px] flex items-center justify-between"
            style={{ borderTop: '1px solid var(--border)', color: 'var(--text-muted)', backgroundColor: 'var(--surface-subtle)' }}
          >
            <span>支持中文 / 拼音 / 容错模糊匹配</span>
            <span className="num">↑↓ Enter</span>
          </div>
        </div>
      )}
    </div>
  );
};
