import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Bot,
  Briefcase,
  CandlestickChart,
  CornerDownLeft,
  Download,
  EyeOff,
  FileSpreadsheet,
  FlaskConical,
  LayoutGrid,
  Loader2,
  Palette,
  PlusCircle,
  Radar,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  SunMoon,
  Terminal,
  TrendingUp,
  Type,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { AggregatedPosition, SymbolSearchItem } from '../../types/api';
import { usePreferences } from '../../context/PreferencesContext';
import { useWorkspaceLayout } from '../../context/WorkspaceLayoutContext';
import { fmtPct, fmtPrice } from '../../utils/format';
import { isValidTickerSyntax, localPositionSearch } from '../../utils/fuzzySearch';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import { Badge, DeltaPill, useDialogOverlay } from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';

type PaletteGroup = '终端快捷指令' | '持仓与全市场美股检索' | '工作台导航' | '快捷操作';

interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  sub?: string;
  shortcut?: string;
  badge?: '持仓' | 'ETF';
  priceText?: string;
  changePct?: number | null;
  rightText?: string;
  tradeSymbol?: string;
  tickerSymbol?: string;
  tickerIsEtf?: boolean;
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
  isCsvMode: _isCsvMode,
  onSync,
  onExportCsv,
  onOpenImportCsv,
  onOpenTrade,
}) => {
  const navigate = useNavigate();
  const {
    privacy,
    togglePrivacy,
    cycleTheme,
    updown,
    setUpdown,
    activeSkin,
    setSurfaceSkin,
    editorialSerif,
    setEditorialSerif,
    toast,
  } = usePreferences();
  const { editMode, toggleEditMode, openFeatureManager } = useWorkspaceLayout();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteHits, setRemoteHits] = useState<SymbolSearchItem[]>([]);
  const [searching, setSearching] = useState(false);

  useDialogOverlay(open, onClose, dialogRef, { autoFocus: false });

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    setRemoteHits([]);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(t);
    };
  }, [open]);

  // Debounced server-side Chinese + fuzzy US symbol search with AbortController cancellation
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q) {
      setRemoteHits([]);
      setSearching(false);
      return;
    }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      void api
        .searchSymbols(q, 10, ac.signal)
        .then((res) => {
          if (!ac.signal.aborted) setRemoteHits(res.items ?? []);
        })
        .catch(() => {
          if (!ac.signal.aborted) setRemoteHits([]);
        })
        .finally(() => {
          if (!ac.signal.aborted) setSearching(false);
        });
    }, 160);
    return () => {
      ac.abort();
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim();
    const qLower = q.toLowerCase();
    const upperQ = q.toUpperCase();

    // Terminal command grammar (inspired by Bloomberg / Gloom: GP NVDA, DES AAPL, BUY MSFT, XRAY, LAB...)
    const cmdItems: PaletteItem[] = [];
    if (upperQ) {
      const parts = upperQ.split(/\s+/).filter(Boolean);
      const verb = parts[0];
      const arg = parts[1] ?? '';
      if ((verb === 'GP' || verb === 'DES' || verb === 'CHART' || verb === 'SEC') && isValidTickerSyntax(arg)) {
        const isSec = verb === 'SEC';
        const tabParam = isSec ? '?tab=news' : verb === 'DES' ? '?tab=fundamentals' : '';
        cmdItems.push({
          id: `cmd:${verb}:${arg}`,
          group: '终端快捷指令',
          label: `${verb} ${arg} · ${isSec ? '查看个股 SEC 公告与资讯' : verb === 'DES' ? '打开公司概览与财报投研' : '直达 K 线交互看盘'}`,
          sub: `跳转至 /research/${arg}${tabParam}`,
          shortcut: 'ENTER',
          tickerSymbol: arg,
          icon: <Terminal className="h-4 w-4" />,
          run: () => {
            navigate(`/research/${encodeURIComponent(arg)}${tabParam}`);
            onClose();
          },
        });
      } else if ((verb === 'BUY' || verb === 'SELL') && isValidTickerSyntax(arg) && canTrade && !isDemo) {
        cmdItems.push({
          id: `cmd:${verb}:${arg}`,
          group: '终端快捷指令',
          label: `${verb} ${arg} · 打开${verb === 'BUY' ? '买入' : '卖出'}委托工单`,
          sub: '遵循券商整股/碎股约束与 180s 风控预检',
          shortcut: 'ENTER',
          tickerSymbol: arg,
          icon: <PlusCircle className="h-4 w-4" />,
          run: () => {
            onClose();
            onOpenTrade({ symbol: arg, side: verb });
          },
        });
      } else if (parts.length === 1) {
        const quickMap: Record<string, { label: string; sub: string; path: string }> = {
          XRAY: { label: 'XRAY · 打开 ETF 穿透与 GICS 行业集中度', sub: '直达 /portfolio 持仓穿透', path: '/portfolio' },
          LAB: { label: 'LAB · 打开策略与风控实验室', sub: 'HIFO 税损收割 · 洗售扫描 · 压力测试', path: '/lab' },
          TAX: { label: 'TAX · 打开 HIFO 税批与分红账本', sub: '直达 /ledger 税务批次与股息日历', path: '/ledger' },
          LEDGER: { label: 'LEDGER · 打开跨券商成交与分红账本', sub: '直达 /ledger', path: '/ledger' },
          RADAR: { label: 'RADAR · 打开美股市场雷达与财报日历', sub: '直达 /radar', path: '/radar' },
          COCKPIT: { label: 'COCKPIT · 返回资产驾驶舱总览', sub: '直达 /cockpit', path: '/cockpit' },
          AI: { label: 'AI · 打开 AI 开放接口、MCP 与密钥中心', sub: '直达 /ai · llms.txt / OpenAPI / 在线试调', path: '/ai' },
          MCP: { label: 'MCP · 打开 AI 开放接口与 MCP 接入指南', sub: '直达 /ai · 一键复制 Claude / Cursor 配置', path: '/ai' },
          SETTINGS: { label: 'SETTINGS · 打开券商连接与系统设置', sub: 'Schwab / IBKR OAuth · MFA · 热配置', path: '/settings' },
        };
        const hit = quickMap[verb];
        if (hit) {
          cmdItems.push({
            id: `cmd:nav:${verb}`,
            group: '终端快捷指令',
            label: hit.label,
            sub: hit.sub,
            shortcut: 'ENTER',
            icon: <Terminal className="h-4 w-4" />,
            run: () => {
              navigate(hit.path);
              onClose();
            },
          });
        }
      }
    }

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
      return {
        id: `sym:${s.symbol}`,
        group: '持仓与全市场美股检索',
        label: s.symbol,
        sub: subParts.join(' · ') || '美股 / ETF',
        badge: s.in_portfolio ? '持仓' : s.asset_type === 'ETF' ? 'ETF' : undefined,
        priceText: s.last_price != null ? fmtPrice(s.last_price) : undefined,
        changePct: s.last_price != null ? s.day_change_pct : null,
        rightText: s.last_price == null && s.exchange ? s.exchange : undefined,
        tradeSymbol: canTrade && !isDemo ? s.symbol : undefined,
        tickerSymbol: s.symbol,
        tickerIsEtf: s.asset_type === 'ETF',
        icon: <span className="num text-[11px] font-bold tracking-tight">{s.symbol.slice(0, 4)}</span>,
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
      { id: 'nav:cockpit', group: '工作台导航', label: '驾驶舱总览 Cockpit', shortcut: 'g c', icon: <Activity className="h-4 w-4" />, run: () => { navigate('/cockpit'); onClose(); } },
      { id: 'nav:portfolio', group: '工作台导航', label: '持仓组合、ETF 穿透与委托', shortcut: 'g p', icon: <Briefcase className="h-4 w-4" />, run: () => { navigate('/portfolio'); onClose(); } },
      { id: 'nav:research', group: '工作台导航', label: '个股深度投研工作台', shortcut: 'g r', icon: <CandlestickChart className="h-4 w-4" />, run: () => { navigate(`/research/${encodeURIComponent(topSym)}`); onClose(); } },
      { id: 'nav:ledger', group: '工作台导航', label: '账本、HIFO 税批与股息', shortcut: 'g l', icon: <FileSpreadsheet className="h-4 w-4" />, run: () => { navigate('/ledger'); onClose(); } },
      { id: 'nav:radar', group: '工作台导航', label: '市场雷达、美股自选与日历', shortcut: 'g d', icon: <Radar className="h-4 w-4" />, run: () => { navigate('/radar'); onClose(); } },
      { id: 'nav:lab', group: '工作台导航', label: '策略与风控实验室 Lab', sub: '税损收割 · 智能再平衡 · 压力测试 · 告警 · 组合简报', shortcut: 'g b', icon: <FlaskConical className="h-4 w-4" />, run: () => { navigate('/lab'); onClose(); } },
      { id: 'nav:ai', group: '工作台导航', label: 'AI 开放接口与 MCP 中心', sub: '只读密钥 · llms.txt · OpenAPI · 一键复制持仓给 AI', icon: <Bot className="h-4 w-4" />, run: () => { navigate('/ai'); onClose(); } },
      { id: 'nav:settings', group: '工作台导航', label: '系统设置与热配置', shortcut: 'g s', icon: <Settings className="h-4 w-4" />, run: () => { navigate('/settings'); onClose(); } },
    ];

    const actAll: PaletteItem[] = [
      { id: 'act:layout', group: '快捷操作', label: editMode ? '退出工作台布局编辑模式' : '开启工作台布局与组件编辑模式', icon: <LayoutGrid className="h-4 w-4" />, run: () => { toggleEditMode(); onClose(); } },
      { id: 'act:features', group: '快捷操作', label: '打开全局尺寸、导航与功能管理', icon: <SlidersHorizontal className="h-4 w-4" />, run: () => { onClose(); openFeatureManager(); } },
      { id: 'act:privacy', group: '快捷操作', label: '切换隐私金额遮罩', sub: privacy ? '当前：已隐藏金额' : '当前：正常显示', icon: <EyeOff className="h-4 w-4" />, run: () => { togglePrivacy(); onClose(); } },
      { id: 'act:theme', group: '快捷操作', label: '切换浅色 / 深色主题', sub: `当前皮肤：${activeSkin}`, icon: <SunMoon className="h-4 w-4" />, run: () => { cycleTheme(); onClose(); } },
      {
        id: 'act:updown',
        group: '快捷操作',
        label: updown === 'us' ? '切换行情配色：A 股 (红涨绿跌)' : '切换行情配色：美股 (绿涨红跌)',
        sub: '与系统告警/撤单红严格解耦',
        icon: <TrendingUp className="h-4 w-4" />,
        run: () => {
          const next = updown === 'us' ? 'cn' : 'us';
          setUpdown(next);
          toast(next === 'cn' ? '已切换为红涨绿跌（系统状态色不变）' : '已切换为绿涨红跌（系统状态色不变）', 'info');
          onClose();
        },
      },
      {
        id: 'act:serif',
        group: '快捷操作',
        label: editorialSerif ? '关闭私人银行衬线标题' : '开启私人银行衬线标题',
        sub: 'Instrument Serif 展示字体',
        icon: <Type className="h-4 w-4" />,
        run: () => {
          setEditorialSerif(!editorialSerif);
          onClose();
        },
      },
      ...(
        [
          { id: 'paper', name: '暖纸 Paper（浅）' },
          { id: 'porcelain', name: '瓷白 Porcelain（浅）' },
          { id: 'graphite', name: '深石墨 Graphite（深）' },
          { id: 'midnight', name: '午夜蓝 Midnight（深）' },
        ] as const
      )
        .filter((sk) => sk.id !== activeSkin)
        .map((sk) => ({
          id: `act:skin:${sk.id}`,
          group: '快捷操作' as PaletteGroup,
          label: `切换皮肤：${sk.name}`,
          sub: 'Meridian 材质底色',
          icon: <Palette className="h-4 w-4" />,
          run: () => {
            setSurfaceSkin(sk.id);
            toast(`已切换至「${sk.name}」皮肤`, 'info');
            onClose();
          },
        })),
      { id: 'act:export', group: '快捷操作', label: '导出持仓明细 CSV', icon: <Download className="h-4 w-4" />, run: () => { onExportCsv(); onClose(); } },
    ];

    if (!isDemo) {
      actAll.unshift({ id: 'act:sync', group: '快捷操作', label: '立即执行全量同步', icon: <RefreshCw className="h-4 w-4" />, run: () => { onSync(); onClose(); } });
      actAll.push({ id: 'act:import', group: '快捷操作', label: '导入持仓 CSV（通用 / 嘉信 / IBKR）', icon: <Upload className="h-4 w-4" />, run: () => { onClose(); onOpenImportCsv(); } });
      if (canTrade) {
        actAll.unshift({ id: 'act:trade', group: '快捷操作', label: '打开多券商交易工单', icon: <PlusCircle className="h-4 w-4" />, run: () => { onClose(); onOpenTrade(); } });
      }
    }

    const filterList = (list: PaletteItem[]) =>
      qLower
        ? list.filter(
            (it) =>
              it.label.toLowerCase().includes(qLower) ||
              (it.sub || '').toLowerCase().includes(qLower) ||
              (it.shortcut || '').toLowerCase().includes(qLower)
          )
        : list;

    return [...cmdItems, ...posItems, ...filterList(navAll), ...filterList(actAll)];
  }, [
    query,
    positions,
    remoteHits,
    navigate,
    onClose,
    privacy,
    togglePrivacy,
    cycleTheme,
    updown,
    setUpdown,
    activeSkin,
    setSurfaceSkin,
    editorialSerif,
    setEditorialSerif,
    toast,
    editMode,
    toggleEditMode,
    openFeatureManager,
    isDemo,
    canTrade,
    onSync,
    onExportCsv,
    onOpenImportCsv,
    onOpenTrade,
  ]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    setActiveIdx((prev) => {
      if (items.length === 0) return 0;
      return prev >= items.length ? items.length - 1 : prev;
    });
  }, [items.length]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-palette-idx="${activeIdx}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIdx, open]);

  if (!open) return null;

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

  const groups: PaletteGroup[] = [
    '终端快捷指令',
    '持仓与全市场美股检索',
    '工作台导航',
    '快捷操作',
  ];

  const node = (
    <div
      className="anim-fade fixed inset-0 z-50 flex items-stretch sm:items-start justify-center backdrop-blur-sm sm:pt-[11vh] sm:px-4"
      style={{ backgroundColor: 'var(--backdrop-scrim)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.target !== inputRef.current) {
            handleKeyDown(e);
          }
        }}
        className="anim-pop popover-surface w-full h-dvh sm:h-auto sm:max-h-[76dvh] sm:max-w-[640px] sm:rounded-[22px] flex flex-col overflow-hidden safe-top safe-bottom outline-none"
      >
        {/* Raycast / Linear Top Command Input */}
        <div
          className="shrink-0 flex items-center gap-3 px-4 sm:px-5 h-14 sm:h-[58px]"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          {searching ? (
            <Loader2 className="h-5 w-5 shrink-0 animate-spin" style={{ color: 'var(--accent)' }} />
          ) : (
            <Search className="h-5 w-5 shrink-0" style={{ color: 'var(--accent)' }} />
          )}
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="搜索股票或执行终端命令"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={items[activeIdx] ? `command-palette-opt-${activeIdx}` : undefined}
            value={query}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜索代码 / 中文 / 拼音，或终端指令（GP NVDA · DES AAPL · BUY MSFT · XRAY）…"
            className="flex-1 min-w-0 bg-transparent text-[15px] outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="press inline-flex h-7 w-7 items-center justify-center rounded-full cursor-pointer"
              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="hidden sm:inline-flex kbd px-2 h-6 text-[10.5px]">
            ESC
          </kbd>
          <button
            type="button"
            onClick={onClose}
            className="sm:hidden press rounded-full px-3 h-8 text-[13px] font-semibold cursor-pointer shrink-0"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
          >
            取消
          </button>
        </div>

        {/* Quick Terminal Command Discovery Strip (shown when query is empty) */}
        {!query.trim() && (
          <div
            className="shrink-0 flex items-center gap-1.5 px-4 sm:px-5 py-2 overflow-x-auto no-scrollbar"
            style={{
              borderBottom: '1px solid var(--border)',
              backgroundColor: 'color-mix(in srgb, var(--surface-subtle) 62%, transparent)',
            }}
          >
            <span className="eyebrow shrink-0 pr-1 flex items-center gap-1">
              <Terminal className="h-3 w-3" style={{ color: 'var(--accent)' }} />
              指令
            </span>
            {[
              { cmd: `GP ${positions[0]?.symbol || 'NVDA'}`, hint: 'K线' },
              { cmd: 'XRAY', hint: 'ETF穿透' },
              { cmd: 'TAX', hint: 'HIFO税批' },
              { cmd: 'LAB', hint: '实验室' },
              { cmd: 'AI', hint: 'MCP中心' },
            ].map((chip) => (
              <button
                key={chip.cmd}
                type="button"
                onClick={() => {
                  setQuery(chip.cmd);
                  inputRef.current?.focus();
                }}
                className="press shrink-0 inline-flex items-center gap-1.5 h-6 rounded-full px-2.5 text-[11px] font-medium cursor-pointer transition-colors bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                style={{
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                <span className="mono font-semibold" style={{ color: 'var(--accent)' }}>
                  {chip.cmd}
                </span>
                <span style={{ color: 'var(--text-muted)' }}>{chip.hint}</span>
              </button>
            ))}
          </div>
        )}

        {/* Results List */}
        <div
          ref={listRef}
          id="command-palette-listbox"
          role="listbox"
          aria-label="命令与标的列表"
          className="flex-1 min-h-0 overflow-y-auto p-2 sm:p-2.5 space-y-3"
        >
          {items.length === 0 ? (
            <div className="py-14 px-4 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              {searching ? '正在全市场检索中文与美股标的…' : '没有匹配的标的或操作'}
            </div>
          ) : (
            groups.map((grp) => {
              const subset = items
                .map((it, globalIdx) => ({ it, globalIdx }))
                .filter((x) => x.it.group === grp);
              if (subset.length === 0) return null;
              return (
                <div key={grp} role="group" aria-label={grp} className="space-y-0.5">
                  <div className="eyebrow px-3 pt-1.5 pb-1">{grp}</div>
                  {subset.map(({ it, globalIdx }) => {
                    const active = globalIdx === activeIdx;
                    return (
                      <div
                        key={it.id}
                        id={`command-palette-opt-${globalIdx}`}
                        role="option"
                        aria-selected={active}
                        data-palette-idx={globalIdx}
                        onMouseEnter={() => setActiveIdx(globalIdx)}
                        style={
                          active
                            ? {
                                backgroundColor: 'var(--surface-hover)',
                                boxShadow: 'inset 0 0 0 1px var(--border-strong)',
                              }
                            : undefined
                        }
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 min-h-[46px] text-left transition-colors"
                      >
                        <button
                          type="button"
                          onClick={it.run}
                          className="flex flex-1 items-center justify-between gap-3 min-w-0 cursor-pointer text-left"
                        >
                          <span className="flex items-center gap-3 min-w-0">
                            {it.tickerSymbol ? (
                              <TickerBadge
                                symbol={it.tickerSymbol}
                                isEtf={it.tickerIsEtf}
                                size="sm"
                                className="h-8 w-8 rounded-xl"
                              />
                            ) : (
                              <span
                                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-colors"
                                style={
                                  active
                                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                                    : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }
                                }
                              >
                                {it.icon}
                              </span>
                            )}
                            <span className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="text-[13.5px] font-semibold tracking-tight num shrink-0">
                                {it.label}
                              </span>
                              {it.badge && (
                                <Badge tone={it.badge === '持仓' ? 'accent' : 'info'}>{it.badge}</Badge>
                              )}
                              {it.sub && (
                                <span className="text-xs truncate max-w-[220px] sm:max-w-[280px]" style={{ color: 'var(--text-muted)' }}>
                                  {it.sub}
                                </span>
                              )}
                            </span>
                          </span>

                          <span className="flex items-center gap-2 shrink-0">
                            {it.priceText && (
                              <span className="num text-[13px] font-semibold">{it.priceText}</span>
                            )}
                            {it.changePct != null && (
                              <DeltaPill value={it.changePct} text={fmtPct(it.changePct)} />
                            )}
                            {it.rightText && (
                              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                                {it.rightText}
                              </span>
                            )}
                            {it.shortcut && (
                              <span className="hidden sm:inline-flex items-center gap-1">
                                {it.shortcut.split(' ').map((k) => (
                                  <kbd key={k} className="kbd uppercase">
                                    {k}
                                  </kbd>
                                ))}
                              </span>
                            )}
                          </span>
                        </button>

                        {it.tradeSymbol && (
                          <button
                            type="button"
                            aria-label={`买入 ${it.tradeSymbol}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onClose();
                              onOpenTrade({ symbol: it.tradeSymbol, side: 'BUY' });
                            }}
                            className="press shrink-0 rounded-full h-7 px-3 text-xs font-semibold cursor-pointer"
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

        {/* Raycast Footer Strip (Desktop) */}
        <div
          className="hidden sm:flex shrink-0 items-center justify-between px-4 py-2.5 text-[11.5px]"
          style={{ borderTop: '1px solid var(--border)', backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
        >
          <span>支持美股检索、拼音容错与终端指令（GP/DES/BUY/SELL/XRAY/LAB）</span>
          <div className="flex items-center gap-3 num">
            <span className="inline-flex items-center gap-1">
              <kbd className="kbd">↑↓</kbd>
              切换
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="kbd">
                <CornerDownLeft className="h-3 w-3 inline" />
              </kbd>
              执行
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(node, document.body) : node;
};
