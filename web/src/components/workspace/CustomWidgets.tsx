import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CandlestickChart,
  Check,
  CheckSquare,
  ExternalLink,
  Plus,
  RotateCcw,
  Square,
  StickyNote,
  Target,
  Trash2,
  Zap,
} from 'lucide-react';
import type { StateResponse } from '../../types/api';
import { usePreferences } from '../../context/PreferencesContext';
import { useWorkspaceLayout, type PageKey, type WidgetInstance } from '../../context/WorkspaceLayoutContext';
import { fmtMoney, fmtPct, fmtPrice } from '../../utils/format';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import { Badge, Button, Card, DeltaPill } from '../ui/Primitives';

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

const CustomWatchlistWidget: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
  state?: StateResponse;
  canTrade: boolean;
  onQuickPeek?: (symbol: string) => void;
  onOpenTrade?: (draft?: TradeDraft) => void;
}> = ({ page, widget, state, canTrade, onQuickPeek, onOpenTrade }) => {
  const navigate = useNavigate();
  const { updateWidget } = useWorkspaceLayout();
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

  const addSymbol = () => {
    const sym = input.trim().toUpperCase().replace(/[^A-Z0-9.-]/g, '');
    if (!sym) return;
    if (!symbols.includes(sym)) {
      updateWidget(page, widget.id, { config: { symbols: [...symbols, sym] } });
    }
    setInput('');
  };

  const removeSymbol = (sym: string) => {
    updateWidget(page, widget.id, { config: { symbols: symbols.filter((s) => s !== sym) } });
  };

  return (
    <Card
      title={widget.title || '自定义标的监控板'}
      subtitle={widget.subtitle || `已关注 ${symbols.length} 只标的 · 支持快速增删与直达投研`}
      action={
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addSymbol();
            }}
            placeholder="添加代码…"
            className="h-7 w-24 rounded-lg px-2 text-xs num uppercase outline-none"
            style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
          />
          <Button variant="secondary" size="xs" onClick={addSymbol} aria-label="添加监控代码">
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      }
    >
      {symbols.length === 0 ? (
        <div className="py-5 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          输入美股代码（如 NVDA、QQQ）添加到你的专属监控板
        </div>
      ) : (
        <div className="space-y-1.5 text-xs">
          {symbols.map((sym) => {
            const pos = posMap.get(sym);
            return (
              <div
                key={sym}
                onClick={() => (onQuickPeek ? onQuickPeek(sym) : navigate(`/research/${encodeURIComponent(sym)}`))}
                className="group flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="num font-bold">{sym}</span>
                  {pos ? (
                    <Badge tone="info">持仓</Badge>
                  ) : (
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      关注
                    </span>
                  )}
                  {pos?.cn_name && (
                    <span className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {pos.cn_name}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                  {pos && (
                    <>
                      <span className="num font-semibold">{fmtPrice(pos.last_price)}</span>
                      <DeltaPill value={pos.day_change_pct} text={fmtPct(pos.day_change_pct)} />
                    </>
                  )}
                  <button
                    type="button"
                    title="深度投研"
                    onClick={() => navigate(`/research/${encodeURIComponent(sym)}`)}
                    className="rounded p-1 hover:bg-[var(--surface)] cursor-pointer"
                    style={{ color: 'var(--accent)' }}
                  >
                    <CandlestickChart className="h-3.5 w-3.5" />
                  </button>
                  {canTrade && onOpenTrade && (
                    <button
                      type="button"
                      onClick={() => onOpenTrade({ symbol: sym, side: 'BUY', price: pos?.last_price ?? undefined })}
                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      买
                    </button>
                  )}
                  <button
                    type="button"
                    title={`移除 ${sym}`}
                    onClick={() => removeSymbol(sym)}
                    className="rounded p-1 opacity-60 hover:opacity-100 cursor-pointer"
                    style={{ color: 'var(--status-danger)' }}
                  >
                    <Trash2 className="h-3 w-3" />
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

const CustomChecklistWidget: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
}> = ({ page, widget }) => {
  const { updateWidget } = useWorkspaceLayout();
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
      action={
        items.some((i) => i.done) ? (
          <button
            type="button"
            onClick={resetAll}
            title="重置全部勾选"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer hover:bg-[var(--surface-hover)]"
            style={{ color: 'var(--text-muted)' }}
          >
            <RotateCcw className="h-3 w-3" /> 重置
          </button>
        ) : undefined
      }
    >
      <div className="space-y-3 text-xs">
        <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-subtle)' }}>
          <div
            className="h-full rounded-full transition-all duration-200"
            style={{ width: `${pct}%`, backgroundColor: pct === 100 ? 'var(--status-success)' : 'var(--accent)' }}
          />
        </div>

        <div className="space-y-1.5">
          {items.map((it) => (
            <div
              key={it.id}
              className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5"
              style={{ backgroundColor: 'var(--surface-subtle)' }}
            >
              <button
                type="button"
                onClick={() => toggleItem(it.id)}
                className="flex items-center gap-2 text-left flex-1 min-w-0 cursor-pointer"
              >
                {it.done ? (
                  <CheckSquare className="h-4 w-4 shrink-0" style={{ color: 'var(--status-success)' }} />
                ) : (
                  <Square className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                )}
                <span
                  className={it.done ? 'line-through opacity-60' : ''}
                  style={{ color: it.done ? 'var(--text-muted)' : 'var(--text)' }}
                >
                  {it.text}
                </span>
              </button>
              <button
                type="button"
                aria-label="删除检查项"
                onClick={() => removeItem(it.id)}
                className="rounded p-1 opacity-55 hover:opacity-100 cursor-pointer"
                style={{ color: 'var(--status-danger)' }}
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-1.5 pt-1">
          <input
            type="text"
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addItem();
            }}
            placeholder="新增交易纪律或每日检查项…"
            className="h-8 flex-1 rounded-lg px-2.5 text-xs outline-none"
            style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
          />
          <Button variant="secondary" size="xs" onClick={addItem}>
            <Plus className="h-3.5 w-3.5" /> 添加
          </Button>
        </div>
      </div>
    </Card>
  );
};

const CustomMemoWidget: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
}> = ({ page, widget }) => {
  const { updateWidget } = useWorkspaceLayout();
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
      action={
        editing ? (
          <Button variant="primary" size="xs" onClick={save}>
            <Check className="h-3.5 w-3.5" /> 保存
          </Button>
        ) : (
          <Button
            variant="secondary"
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
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={5}
          placeholder="写下你的策略规划、加减仓条件或复盘笔记…"
          className="w-full rounded-xl p-3 text-xs leading-relaxed outline-none resize-y"
          style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)', color: 'var(--text)' }}
        />
      ) : (
        <div
          className="rounded-xl p-3 text-xs leading-relaxed whitespace-pre-wrap min-h-[84px]"
          style={{ backgroundColor: 'var(--surface-subtle)', color: stored ? 'var(--text-secondary)' : 'var(--text-muted)' }}
        >
          {stored || '点击右上角「编辑笔记」记录你的投研观察与交易计划。'}
        </div>
      )}
    </Card>
  );
};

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

  return (
    <Card
      title={widget.title || '资产 / 股息目标进度器'}
      subtitle={widget.subtitle || note}
      action={
        <Badge tone={pct >= 100 ? 'success' : 'info'}>
          <Target className="h-3 w-3" /> {pct.toFixed(1)}%
        </Badge>
      }
    >
      <div className="space-y-3 text-xs">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <div style={{ color: 'var(--text-muted)' }}>当前 {metricLabel}</div>
            <div className="num text-xl font-bold mt-0.5">{fmtMoney(currentVal, privacy)}</div>
          </div>
          <div className="text-right">
            <div style={{ color: 'var(--text-muted)' }}>设定目标</div>
            <div className="num text-sm font-semibold mt-0.5" style={{ color: 'var(--accent)' }}>
              {fmtMoney(target, privacy)}
            </div>
          </div>
        </div>

        <div className="h-2.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-subtle)' }}>
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${pct}%`,
              backgroundColor: pct >= 100 ? 'var(--status-success)' : 'var(--accent)',
            }}
          />
        </div>

        <div className="flex items-center justify-between num text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <span>已完成 {pct.toFixed(1)}%</span>
          <span>
            {remaining <= 0 ? '已达成目标！' : `距目标还差 ${fmtMoney(remaining, privacy)}`}
          </span>
        </div>
      </div>
    </Card>
  );
};

const CustomShortcutsWidget: React.FC<{
  widget: WidgetInstance;
  canTrade: boolean;
  onOpenTrade?: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ widget, canTrade, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const { togglePrivacy, cycleTheme } = usePreferences();

  const links = useMemo<ShortcutLink[]>(() => {
    const raw = widget.config?.links;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((x) => x && typeof x === 'object')
      .map((x, idx) => ({
        id: String((x as ShortcutLink).id || `lnk-${idx}`),
        label: String((x as ShortcutLink).label || '快捷入口'),
        target: String((x as ShortcutLink).target || '/cockpit'),
        kind: ((x as ShortcutLink).kind || 'route') as ShortcutLink['kind'],
      }));
  }, [widget.config?.links]);

  const handleClick = (link: ShortcutLink) => {
    if (link.kind === 'external') {
      window.open(link.target, '_blank', 'noopener,noreferrer');
      return;
    }
    if (link.kind === 'action') {
      if (link.target === 'action:sync') onSync?.();
      else if (link.target === 'action:trade' && canTrade) onOpenTrade?.();
      else if (link.target === 'action:privacy') togglePrivacy();
      else if (link.target === 'action:theme') cycleTheme();
      return;
    }
    navigate(link.target);
  };

  return (
    <Card
      title={widget.title || '自定义快捷功能入口'}
      subtitle={widget.subtitle || '点击即可跳转常用页面、个股、外部工具或执行系统操作'}
    >
      {links.length === 0 ? (
        <div className="py-5 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          可在布局编辑模式下点击齿轮按钮添加快捷入口
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2 text-xs">
          {links.map((lnk) => (
            <button
              key={lnk.id}
              type="button"
              onClick={() => handleClick(lnk)}
              className="flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left font-medium cursor-pointer transition-colors hover:bg-[var(--surface-hover)]"
              style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
            >
              <span className="truncate flex items-center gap-1.5">
                <Zap className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                <span className="truncate">{lnk.label}</span>
              </span>
              {lnk.kind === 'external' && (
                <ExternalLink className="h-3 w-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
              )}
            </button>
          ))}
        </div>
      )}
    </Card>
  );
};
