import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Briefcase,
  CandlestickChart,
  Download,
  EyeOff,
  FileSpreadsheet,
  LayoutGrid,
  Loader2,
  PlusCircle,
  Radar,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  SunMoon,
  Upload,
} from 'lucide-react';
import { api } from '../../api/client';
import type { AggregatedPosition, SymbolSearchItem } from '../../types/api';
import { usePreferences } from '../../context/PreferencesContext';
import { useWorkspaceLayout } from '../../context/WorkspaceLayoutContext';
import { fmtPct, fmtPrice } from '../../utils/format';
import { isValidTickerSyntax, localPositionSearch } from '../../utils/fuzzySearch';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import { Modal } from '../ui/Primitives';

interface PaletteItem {
  id: string;
  group: '持仓与全市场美股检索' | '工作台导航' | '快捷操作';
  label: string;
  sub?: string;
  badge?: string;
  right?: string;
  tradeSymbol?: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC<{
  open: boolean;
  onClose: () => void;
  positions: AggregatedPosition[];
  isDemo: boolean;
  canTrade: boolean;
  isCsvMode: boolean;
  onSync: () => void;
  onExportCsv: () => void;
  onOpenImportCsv: () => void;
  onOpenTrade: (draft?: TradeDraft) => void;
}> = ({
  open,
  onClose,
  positions,
  isDemo,
  canTrade,
  isCsvMode,
  onSync,
  onExportCsv,
  onOpenImportCsv,
  onOpenTrade,
}) => {
  const navigate = useNavigate();
  const { togglePrivacy, cycleTheme } = usePreferences();
  const { editMode, toggleEditMode, openFeatureManager } = useWorkspaceLayout();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteHits, setRemoteHits] = useState<SymbolSearchItem[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setRemoteHits([]);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  // Debounced server-side Chinese + fuzzy US symbol search
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q) {
      setRemoteHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      void api
        .searchSymbols(q, 10)
        .then((res) => {
          if (!cancelled) setRemoteHits(res.items ?? []);
        })
        .catch(() => {
          if (!cancelled) setRemoteHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim();
    const qLower = q.toLowerCase();
    const upperQ = q.toUpperCase();

    const merged = new Map<string, SymbolSearchItem>();
    for (const loc of localPositionSearch(positions, q, q ? 8 : 5)) {
      merged.set(loc.symbol, loc);
    }
    if (q) {
      for (const r of remoteHits) {
        const prev = merged.get(r.symbol);
        if (!prev) {
          merged.set(r.symbol, r);
        } else {
          merged.set(r.symbol, {
            ...prev,
            cn_name: prev.cn_name || r.cn_name,
            name: prev.name || r.name,
            exchange: prev.exchange || r.exchange,
            score: Math.max(prev.score, r.score),
          });
        }
      }
    }

    const sortedSymbols = Array.from(merged.values())
      .sort(
        (a, b) =>
          b.score - a.score ||
          (b.in_portfolio ? 1 : 0) - (a.in_portfolio ? 1 : 0) ||
          a.symbol.localeCompare(b.symbol)
      )
      .slice(0, q ? 10 : 5);

    const posItems: PaletteItem[] = sortedSymbols.map((s) => {
      const subParts = [s.cn_name, s.name && s.name !== s.cn_name ? s.name : ''].filter(Boolean);
      const rightParts: string[] = [];
      if (s.last_price != null) {
        rightParts.push(fmtPrice(s.last_price));
        if (s.day_change_pct != null) rightParts.push(fmtPct(s.day_change_pct));
      } else if (s.exchange) {
        rightParts.push(s.exchange);
      }
      return {
        id: `sym:${s.symbol}`,
        group: '持仓与全市场美股检索',
        label: s.symbol,
        sub: subParts.join(' · ') || '美股 / ETF',
        badge: s.in_portfolio ? '持仓' : s.asset_type === 'ETF' ? 'ETF' : undefined,
        right: rightParts.join(' · ') || undefined,
        tradeSymbol: canTrade && !isDemo ? s.symbol : undefined,
        icon: <span className="num text-[11px] font-bold w-5 text-center">$</span>,
        run: () => {
          navigate(`/research/${encodeURIComponent(s.symbol)}`);
          onClose();
        },
      };
    });

    if (isValidTickerSyntax(upperQ) && !merged.has(upperQ)) {
      posItems.push({
        id: `direct:${upperQ}`,
        group: '持仓与全市场美股检索',
        label: `前往个股投研：${upperQ}`,
        sub: '直接打开美股 / ETF 深度投研面板',
        tradeSymbol: canTrade && !isDemo ? upperQ : undefined,
        icon: <CandlestickChart className="h-4 w-4" />,
        run: () => {
          navigate(`/research/${encodeURIComponent(upperQ)}`);
          onClose();
        },
      });
    }

    const topSym = positions[0]?.symbol || 'NVDA';
    const navAll: PaletteItem[] = [
      { id: 'nav:cockpit', group: '工作台导航', label: '驾驶舱总览 Cockpit', sub: 'g c', icon: <Activity className="h-4 w-4" />, run: () => { navigate('/cockpit'); onClose(); } },
      { id: 'nav:portfolio', group: '工作台导航', label: '持仓组合、ETF 穿透与委托', sub: 'g p', icon: <Briefcase className="h-4 w-4" />, run: () => { navigate('/portfolio'); onClose(); } },
      { id: 'nav:research', group: '工作台导航', label: '个股深度投研工作台', sub: 'g r', icon: <CandlestickChart className="h-4 w-4" />, run: () => { navigate(`/research/${encodeURIComponent(topSym)}`); onClose(); } },
      { id: 'nav:ledger', group: '工作台导航', label: '账本、HIFO 税批与股息', sub: 'g l', icon: <FileSpreadsheet className="h-4 w-4" />, run: () => { navigate('/ledger'); onClose(); } },
      { id: 'nav:radar', group: '工作台导航', label: '市场雷达、美股自选与日历', sub: 'g d', icon: <Radar className="h-4 w-4" />, run: () => { navigate('/radar'); onClose(); } },
      { id: 'nav:settings', group: '工作台导航', label: '系统设置与热配置', sub: 'g s', icon: <Settings className="h-4 w-4" />, run: () => { navigate('/settings'); onClose(); } },
    ];

    const actAll: PaletteItem[] = [
      { id: 'act:layout', group: '快捷操作', label: editMode ? '退出工作台布局编辑模式' : '开启工作台布局与组件编辑模式', icon: <LayoutGrid className="h-4 w-4" />, run: () => { toggleEditMode(); onClose(); } },
      { id: 'act:features', group: '快捷操作', label: '打开全局尺寸、导航与功能管理', icon: <SlidersHorizontal className="h-4 w-4" />, run: () => { onClose(); openFeatureManager(); } },
      { id: 'act:privacy', group: '快捷操作', label: '切换隐私金额遮罩', icon: <EyeOff className="h-4 w-4" />, run: () => { togglePrivacy(); onClose(); } },
      { id: 'act:theme', group: '快捷操作', label: '切换浅色 / 深色主题', icon: <SunMoon className="h-4 w-4" />, run: () => { cycleTheme(); onClose(); } },
      { id: 'act:export', group: '快捷操作', label: '导出持仓明细 CSV', icon: <Download className="h-4 w-4" />, run: () => { onExportCsv(); onClose(); } },
    ];

    if (!isDemo) {
      actAll.unshift({ id: 'act:sync', group: '快捷操作', label: '立即执行全量同步', icon: <RefreshCw className="h-4 w-4" />, run: () => { onSync(); onClose(); } });
      if (isCsvMode) {
        actAll.push({ id: 'act:import', group: '快捷操作', label: '导入嘉信持仓 CSV', icon: <Upload className="h-4 w-4" />, run: () => { onClose(); onOpenImportCsv(); } });
      }
      if (canTrade) {
        actAll.unshift({ id: 'act:trade', group: '快捷操作', label: '打开多券商交易工单', icon: <PlusCircle className="h-4 w-4" />, run: () => { onClose(); onOpenTrade(); } });
      }
    }

    const filterList = (list: PaletteItem[]) =>
      qLower ? list.filter((it) => it.label.toLowerCase().includes(qLower) || (it.sub || '').toLowerCase().includes(qLower)) : list;

    return [...posItems, ...filterList(navAll), ...filterList(actAll)];
  }, [query, positions, remoteHits, navigate, onClose, togglePrivacy, cycleTheme, editMode, toggleEditMode, openFeatureManager, isDemo, canTrade, isCsvMode, onSync, onExportCsv, onOpenImportCsv, onOpenTrade]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (composingRef.current || e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter' && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx].run();
    }
  };

  const groups: Array<'持仓与全市场美股检索' | '工作台导航' | '快捷操作'> = [
    '持仓与全市场美股检索',
    '工作台导航',
    '快捷操作',
  ];

  return (
    <Modal open={open} onClose={onClose} alignTop maxWidth="max-w-xl">
      <div className="-m-5">
        <div className="flex items-center gap-2.5 px-4 py-3" style={{ borderBottom: '1px solid var(--border)' }}>
          {searching ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" style={{ color: 'var(--accent)' }} />
          ) : (
            <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜索代码 / 中文名 / 拼音（如 爱奇艺、英伟达、aqy、NVDA）或快捷命令…"
            className="w-full bg-transparent text-sm outline-none"
          />
          <kbd
            className="hidden sm:inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] num"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}
          >
            ESC
          </kbd>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {searching ? '正在全市场检索中文与美股标的…' : '没有匹配的标的或操作'}
            </div>
          ) : (
            groups.map((grp) => {
              const subset = items
                .map((it, globalIdx) => ({ it, globalIdx }))
                .filter((x) => x.it.group === grp);
              if (subset.length === 0) return null;
              return (
                <div key={grp} className="mb-2 last:mb-0">
                  <div className="px-2.5 py-1 text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    {grp}
                  </div>
                  {subset.map(({ it, globalIdx }) => {
                    const active = globalIdx === activeIdx;
                    return (
                      <div
                        key={it.id}
                        onMouseEnter={() => setActiveIdx(globalIdx)}
                        style={active ? { backgroundColor: 'var(--surface-hover)' } : undefined}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm transition-colors"
                      >
                        <button
                          type="button"
                          onClick={it.run}
                          className="flex flex-1 items-center justify-between gap-3 min-w-0 cursor-pointer text-left"
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <span style={{ color: 'var(--text-muted)' }}>{it.icon}</span>
                            <span className="font-semibold num shrink-0">{it.label}</span>
                            {it.badge && (
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-semibold shrink-0"
                                style={{
                                  backgroundColor: it.badge === '持仓' ? 'var(--accent-soft)' : 'var(--status-info-soft)',
                                  color: it.badge === '持仓' ? 'var(--accent)' : 'var(--status-info)',
                                }}
                              >
                                {it.badge}
                              </span>
                            )}
                            {it.sub && (
                              <span className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                                {it.sub}
                              </span>
                            )}
                          </span>
                          {it.right && (
                            <span className="num text-xs shrink-0" style={{ color: 'var(--text-secondary)' }}>
                              {it.right}
                            </span>
                          )}
                        </button>
                        {it.tradeSymbol && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onClose();
                              onOpenTrade({ symbol: it.tradeSymbol, side: 'BUY' });
                            }}
                            className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold cursor-pointer hover:opacity-90"
                            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                          >
                            下单
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
};
