import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  CandlestickChart,
  Check,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  Plus,
  RotateCcw,
  StickyNote,
  Target,
  Trash2,
  Zap,
} from 'lucide-react';
import type { StateResponse } from '../../types/api';
import { usePreferences, usePreferencesActions } from '../../context/PreferencesContext';
import { useWorkspaceLayoutActions, type PageKey, type WidgetInstance } from '../../context/WorkspaceLayoutContext';
import { useSymbolPrefetch } from '../../hooks/useSymbolPrefetch';
import { fmtMoney, fmtPct, fmtPrice } from '../../utils/format';
import { isValidTickerSyntax } from '../../utils/fuzzySearch';
import { safeExternalUrl, safeInternalRoute } from '../../utils/url';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import { Badge, Button, Card, DeltaPill, EmptyState, IconButton, ProgressBar } from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';

interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

interface ShortcutLink {
  id: string;
  label: string;
  target: string;
  kind: 'route' | 'external' | 'action';
}

export const CustomWidgetRenderer: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
  state?: StateResponse;
  canTrade: boolean;
  onQuickPeek?: (symbol: string) => void;
  onOpenTrade?: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ page, widget, state, canTrade, onQuickPeek, onOpenTrade, onSync }) => {
  switch (widget.type) {
    case 'custom_watchlist':
      return (
        <CustomWatchlistWidget
          page={page}
          widget={widget}
          state={state}
          canTrade={canTrade}
          onQuickPeek={onQuickPeek}
          onOpenTrade={onOpenTrade}
        />
      );
    case 'custom_checklist':
      return <CustomChecklistWidget page={page} widget={widget} />;
    case 'custom_memo':
      return <CustomMemoWidget page={page} widget={widget} />;
    case 'custom_goal':
      return <CustomGoalWidget widget={widget} state={state} />;
    case 'custom_shortcuts':
      return (
        <CustomShortcutsWidget
          widget={widget}
          canTrade={canTrade}
          onOpenTrade={onOpenTrade}
          onSync={onSync}
        />
      );
    default:
      return null;
  }
};

/* ==================== 1. Custom Watchlist Widget ==================== */
const CustomWatchlistWidget: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
  state?: StateResponse;
  canTrade: boolean;
  onQuickPeek?: (symbol: string) => void;
  onOpenTrade?: (draft?: TradeDraft) => void;
}> = ({ page, widget, state, canTrade, onQuickPeek, onOpenTrade }) => {
  const navigate = useNavigate();
  const { toast } = usePreferencesActions();
  const { updateWidget } = useWorkspaceLayoutActions();
  const { getPrefetchHandlers } = useSymbolPrefetch(true, canTrade);
  const [input, setInput] = useState('');

  const symbols = useMemo<string[]>(() => {
    const raw = widget.config?.symbols;
    if (!Array.isArray(raw)) return ['NVDA', 'AAPL', 'MSFT', 'VOO'];
    return raw.map((s) => String(s).trim().toUpperCase()).filter(Boolean);
  }, [widget.config?.symbols]);

  const posMap = useMemo(() => {
    const map = new Map<string, NonNullable<StateResponse['portfolio']>['positions'][number]>();
    for (const p of state?.portfolio?.positions ?? []) {
      map.set(p.symbol.toUpperCase(), p);
    }
    return map;
  }, [state?.portfolio?.positions]);

  const addSymbol = (rawVal?: string) => {
    const sym = (rawVal ?? input).trim().toUpperCase().replace(/[^A-Z0-9.-]/g, '');
    if (!sym) return;
    if (!isValidTickerSyntax(sym)) {
      toast('请输入有效的美股/ETF 代码（如 NVDA、BRK.B）', 'warning');
      return;
    }
    if (!symbols.includes(sym)) {
      updateWidget(page, widget.id, { config: { symbols: [...symbols, sym] } });
    }
    if (rawVal === undefined) setInput('');
  };

  const removeSymbol = (sym: string) => {
    updateWidget(page, widget.id, { config: { symbols: symbols.filter((s) => s !== sym) } });
  };

  return (
    <Card
      title={widget.title || '自定义标的监控板'}
      subtitle={widget.subtitle || `已关注 ${symbols.length} 只标的 · 支持快速增删与直达投研`}
      icon={<CandlestickChart className="h-4 w-4" />}
      action={
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={input}
            aria-label="输入要添加的美股代码"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addSymbol();
            }}
            placeholder="添加代码…"
            className="field h-8 w-28 px-2.5 text-xs num uppercase"
          />
          <Button variant="soft" size="sm" onClick={() => addSymbol()} aria-label="添加监控代码">
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      }
    >
      {symbols.length === 0 ? (
        <div className="subtle-surface rounded-2xl">
          <EmptyState
            compact
            title="暂无自选监控标的"
            description="输入美股代码（如 NVDA、QQQ）添加到你的专属监控板"
            action={
              <>
                {['NVDA', 'AAPL', 'VOO', 'QQQ'].map((quick) => (
                  <button
                    key={quick}
                    type="button"
                    onClick={() => addSymbol(quick)}
                    className="press num rounded-full px-3 py-1 text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    + {quick}
                  </button>
                ))}
              </>
            }
          />
        </div>
      ) : (
        <div className="space-y-2">
          {symbols.map((sym) => {
            const pos = posMap.get(sym);
            return (
              <div
                key={sym}
                className="subtle-surface row-hover group flex items-center justify-between gap-2.5 rounded-2xl px-3.5 py-2.5"
              >
                <button
                  type="button"
                  {...getPrefetchHandlers(sym)}
                  onClick={() => (onQuickPeek ? onQuickPeek(sym) : navigate(`/research/${encodeURIComponent(sym)}`))}
                  className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                >
                  <TickerBadge
                    symbol={sym}
                    isEtf={pos?.asset_type === 'ETF'}
                    size="sm"
                    className="h-8 w-8 rounded-xl"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="num text-[13.5px] font-bold tracking-tight">{sym}</span>
                      {pos ? <Badge tone="accent">持仓</Badge> : <Badge tone="neutral">关注</Badge>}
                    </div>
                    {pos?.cn_name && (
                      <div className="truncate text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {pos.cn_name}
                      </div>
                    )}
                  </div>
                </button>

                <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                  {pos && (
                    <div className="text-right mr-0.5">
                      <div className="num text-[13.5px] font-semibold">{fmtPrice(pos.last_price)}</div>
                      <div className="mt-0.5 flex justify-end">
                        <DeltaPill value={pos.day_change_pct} text={fmtPct(pos.day_change_pct)} />
                      </div>
                    </div>
                  )}
                  <IconButton
                    size="sm"
                    label={`深度投研 ${sym}`}
                    onClick={() => navigate(`/research/${encodeURIComponent(sym)}`)}
                  >
                    <CandlestickChart className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  </IconButton>
                  {canTrade && onOpenTrade && (
                    <Button
                      variant="soft"
                      size="xs"
                      onClick={() => onOpenTrade({ symbol: sym, side: 'BUY', price: pos?.last_price ?? undefined })}
                    >
                      买
                    </Button>
                  )}
                  <button
                    type="button"
                    title={`移除 ${sym}`}
                    aria-label={`移除 ${sym}`}
                    onClick={() => removeSymbol(sym)}
                    className="press inline-flex h-8 w-8 items-center justify-center rounded-xl opacity-65 hover:opacity-100 hover:bg-[var(--status-danger-soft)] cursor-pointer"
                    style={{ color: 'var(--status-danger)' }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
};

/* ==================== 2. Custom Checklist Widget ==================== */
const CustomChecklistWidget: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
}> = ({ page, widget }) => {
  const { updateWidget } = useWorkspaceLayoutActions();
  const [newText, setNewText] = useState('');

  const items = useMemo<ChecklistItem[]>(() => {
    const raw = widget.config?.items;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((x) => x && typeof x === 'object')
      .map((x, idx) => ({
        id: String((x as ChecklistItem).id || `item-${idx}`),
        text: String((x as ChecklistItem).text || ''),
        done: Boolean((x as ChecklistItem).done),
      }));
  }, [widget.config?.items]);

  const doneCount = items.filter((i) => i.done).length;
  const pct = items.length > 0 ? Math.round((doneCount / items.length) * 100) : 0;

  const toggleItem = (id: string) => {
    updateWidget(page, widget.id, {
      config: { items: items.map((it) => (it.id === id ? { ...it, done: !it.done } : it)) },
    });
  };

  const addItem = () => {
    const text = newText.trim();
    if (!text) return;
    const next: ChecklistItem = { id: `chk-${Date.now().toString(36)}`, text, done: false };
    updateWidget(page, widget.id, { config: { items: [...items, next] } });
    setNewText('');
  };

  const removeItem = (id: string) => {
    updateWidget(page, widget.id, { config: { items: items.filter((it) => it.id !== id) } });
  };

  const resetAll = () => {
    updateWidget(page, widget.id, {
      config: { items: items.map((it) => ({ ...it, done: false })) },
    });
  };

  return (
    <Card
      title={widget.title || '交易纪律 / 每日检查清单'}
      subtitle={widget.subtitle || `完成进度 ${doneCount}/${items.length} (${pct}%)`}
      icon={<CheckSquare className="h-4 w-4" />}
      action={
        items.some((i) => i.done) ? (
          <Button variant="ghost" size="xs" onClick={resetAll} title="重置全部勾选">
            <RotateCcw className="h-3.5 w-3.5" /> 重置
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-3.5">
        {/* Progress Header */}
        <div
          className="rounded-2xl p-3.5 space-y-2"
          style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
        >
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span
                className="num text-[22px] font-semibold tracking-tight leading-none"
                style={{ color: pct === 100 ? 'var(--status-success)' : 'var(--text)' }}
              >
                {pct}%
              </span>
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                已完成 {doneCount} / {items.length} 项纪律
              </span>
            </div>
            {pct === 100 && items.length > 0 && <Badge tone="success">今日达标</Badge>}
          </div>
          <div className="h-2 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${pct}%`, backgroundColor: pct === 100 ? 'var(--status-success)' : 'var(--accent)' }}
            />
          </div>
        </div>

        {/* Checklist Items */}
        <div className="space-y-2">
          {items.map((it) => (
            <div
              key={it.id}
              className="bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] transition-colors flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5"
              style={{
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={it.done}
                onClick={() => toggleItem(it.id)}
                className="flex items-center gap-3 text-left flex-1 min-w-0 min-h-[28px] cursor-pointer"
              >
                <span
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition-colors"
                  style={
                    it.done
                      ? { backgroundColor: 'var(--status-success)', color: 'var(--status-success-contrast)' }
                      : {
                          backgroundColor: 'var(--surface-inset)',
                          boxShadow: 'inset 0 0 0 1.5px var(--border-strong)',
                        }
                  }
                >
                  {it.done && <Check className="h-3.5 w-3.5" />}
                </span>
                <span
                  className={`text-[13px] leading-snug ${it.done ? 'line-through opacity-60' : 'font-medium'}`}
                  style={{ color: it.done ? 'var(--text-muted)' : 'var(--text)' }}
                >
                  {it.text}
                </span>
              </button>
              <button
                type="button"
                aria-label="删除检查项"
                onClick={() => removeItem(it.id)}
                className="press inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl opacity-60 hover:opacity-100 hover:bg-[var(--status-danger-soft)] cursor-pointer"
                style={{ color: 'var(--status-danger)' }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Add Item Row */}
        <div className="flex items-center gap-2 pt-0.5">
          <input
            type="text"
            value={newText}
            aria-label="新增交易纪律或每日检查项"
            onChange={(e) => setNewText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addItem();
            }}
            placeholder="新增交易纪律或每日检查项…"
            className="field h-9 flex-1 text-xs"
          />
          <Button variant="secondary" size="sm" onClick={addItem}>
            <Plus className="h-3.5 w-3.5" /> 添加
          </Button>
        </div>
      </div>
    </Card>
  );
};

/* ==================== 3. Custom Memo Widget ==================== */
const CustomMemoWidget: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
}> = ({ page, widget }) => {
  const { updateWidget } = useWorkspaceLayoutActions();
  const stored = typeof widget.config?.content === 'string' ? widget.config.content : '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(stored);

  const save = () => {
    updateWidget(page, widget.id, { config: { content: draft } });
    setEditing(false);
  };

  return (
    <Card
      title={widget.title || '投研备忘录 / 策略笔记'}
      subtitle={widget.subtitle || '记录目标价位、仓位纪律与复盘要点'}
      icon={<StickyNote className="h-4 w-4" />}
      action={
        editing ? (
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="xs" onClick={() => setEditing(false)}>
              取消
            </Button>
            <Button variant="primary" size="xs" onClick={save}>
              <Check className="h-3.5 w-3.5" /> 保存
            </Button>
          </div>
        ) : (
          <Button
            variant="soft"
            size="xs"
            onClick={() => {
              setDraft(stored);
              setEditing(true);
            }}
          >
            <StickyNote className="h-3.5 w-3.5" /> 编辑笔记
          </Button>
        )
      }
    >
      {editing ? (
        <div className="space-y-2">
          <textarea
            value={draft}
            aria-label="投研备忘录正文"
            onChange={(e) => setDraft(e.target.value)}
            rows={5}
            placeholder="写下你的策略规划、加减仓条件或复盘笔记…"
            className="field h-auto min-h-[132px] py-3 text-[13px] leading-relaxed resize-y"
          />
          <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span>自动持久化至当前工作台布局配置</span>
            <span className="num">{draft.length} 字</span>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setDraft(stored);
            setEditing(true);
          }}
          className="bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] transition-colors w-full text-left rounded-2xl p-4 text-[13px] leading-relaxed whitespace-pre-wrap min-h-[104px] cursor-pointer"
          style={{
            boxShadow: stored
              ? 'inset 3px 0 0 0 var(--accent), inset 0 0 0 1px var(--border)'
              : 'inset 0 0 0 1px var(--border)',
            color: stored ? 'var(--text-secondary)' : 'var(--text-muted)',
          }}
        >
          {stored || '点击此处或右上角「编辑笔记」记录你的投研观察与交易计划。'}
        </button>
      )}
    </Card>
  );
};

/* ==================== 4. Custom Goal Widget ==================== */
const CustomGoalWidget: React.FC<{
  widget: WidgetInstance;
  state?: StateResponse;
}> = ({ widget, state }) => {
  const { privacy } = usePreferences();
  const metric = (widget.config?.metric as 'total_assets' | 'annual_dividend' | 'cash') || 'total_assets';
  const target = Math.max(1, Number(widget.config?.target ?? 250000));
  const note = typeof widget.config?.note === 'string' ? widget.config.note : '里程碑进度追踪';

  const currentVal =
    metric === 'annual_dividend'
      ? state?.portfolio?.annual_dividend ?? 0
      : metric === 'cash'
      ? state?.portfolio?.cash ?? 0
      : state?.portfolio?.total_assets ?? 0;

  const metricLabel =
    metric === 'annual_dividend' ? '预估年化股息' : metric === 'cash' ? '账户现金储备' : '总净资产 (含现金)';

  const pct = Math.min(100, Math.max(0, (currentVal / target) * 100));
  const remaining = Math.max(0, target - currentVal);
  const reached = remaining <= 0;

  return (
    <Card
      title={widget.title || '资产 / 股息目标进度器'}
      subtitle={widget.subtitle || note}
      icon={<Target className="h-4 w-4" />}
      action={
        <Badge tone={reached ? 'success' : 'accent'} className="num">
          {reached ? <CheckCircle2 className="h-3 w-3" /> : <Target className="h-3 w-3" />}
          {pct.toFixed(1)}%
        </Badge>
      }
    >
      <div
        className="rounded-2xl p-4 space-y-4"
        style={{
          background:
            'radial-gradient(120% 140% at 0% 0%, var(--accent-soft), transparent 62%), var(--surface-subtle)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              当前 {metricLabel}
            </div>
            <div className="num text-[26px] sm:text-[30px] font-semibold tracking-tight leading-tight mt-1 truncate">
              {fmtMoney(currentVal, privacy)}
            </div>
          </div>

          <div className="text-right">
            <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              设定目标
            </div>
            <div className="num text-[16px] font-semibold mt-0.5" style={{ color: 'var(--accent)' }}>
              {fmtMoney(target, privacy)}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <ProgressBar
            value={pct}
            max={100}
            height="sm"
            color={reached ? 'var(--status-success)' : 'var(--accent)'}
          />

          <div className="flex items-center justify-between gap-2 num text-xs" style={{ color: 'var(--text-secondary)' }}>
            <span>已完成 {pct.toFixed(1)}%</span>
            <span style={{ color: reached ? 'var(--status-success)' : 'var(--text-muted)' }}>
              {reached ? '已达成目标！' : `距目标还差 ${fmtMoney(remaining, privacy)}`}
            </span>
          </div>
        </div>
      </div>
    </Card>
  );
};

/* ==================== 5. Custom Shortcuts Widget ==================== */
const CustomShortcutsWidget: React.FC<{
  widget: WidgetInstance;
  canTrade: boolean;
  onOpenTrade?: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ widget, canTrade, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const { togglePrivacy, cycleTheme, toast } = usePreferencesActions();

  const links = useMemo<ShortcutLink[]>(() => {
    const raw = widget.config?.links;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((x) => x && typeof x === 'object')
      .slice(0, 24)
      .map((x, idx) => ({
        id: String((x as ShortcutLink).id || `lnk-${idx}`),
        label: String((x as ShortcutLink).label || '快捷入口').slice(0, 48),
        target: String((x as ShortcutLink).target || '/cockpit').slice(0, 512),
        kind: ((x as ShortcutLink).kind || 'route') as ShortcutLink['kind'],
      }));
  }, [widget.config?.links]);

  const handleClick = (link: ShortcutLink) => {
    if (link.kind === 'external') {
      const safe = safeExternalUrl(link.target);
      if (!safe) {
        toast('已拦截不安全的外部链接（仅允许 http/https 协议）', 'danger');
        return;
      }
      window.open(safe, '_blank', 'noopener,noreferrer');
      return;
    }
    if (link.kind === 'action') {
      if (link.target === 'action:sync') onSync?.();
      else if (link.target === 'action:trade') {
        if (canTrade) onOpenTrade?.();
        else toast('当前为只读模式，暂不可打开委托抽屉', 'info');
      }
      else if (link.target === 'action:privacy') togglePrivacy();
      else if (link.target === 'action:theme') cycleTheme();
      return;
    }
    navigate(safeInternalRoute(link.target));
  };

  return (
    <Card
      title={widget.title || '自定义快捷功能入口'}
      subtitle={widget.subtitle || '点击即可跳转常用页面、个股、外部工具或执行系统操作'}
      icon={<Zap className="h-4 w-4" />}
    >
      {links.length === 0 ? (
        <div className="subtle-surface rounded-2xl">
          <EmptyState compact title="暂无快捷功能入口" description="可在布局编辑模式下点击调节按钮添加快捷入口" />
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {links.map((lnk) => {
            const tradeLocked = lnk.kind === 'action' && lnk.target === 'action:trade' && !canTrade;
            return (
            <button
              key={lnk.id}
              type="button"
              disabled={tradeLocked}
              title={tradeLocked ? '当前为只读模式，登录后可下单' : undefined}
              onClick={() => handleClick(lnk)}
              className="press bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] transition-colors flex items-center justify-between gap-2.5 rounded-2xl px-3.5 py-3 text-left cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              style={{
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                  style={
                    lnk.kind === 'action'
                      ? { backgroundColor: 'var(--status-info-soft)', color: 'var(--status-info)' }
                      : { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                  }
                >
                  <Zap className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold truncate">{lnk.label}</div>
                  <div className="mono text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                    {lnk.target}
                  </div>
                </div>
              </div>
              {lnk.kind === 'external' ? (
                <ExternalLink className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
              ) : (
                <ArrowUpRight className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              )}
            </button>
            );
          })}
        </div>
      )}
    </Card>
  );
};
