import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Calculator,
  CheckCircle2,
  Layers,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import { api, ApiError } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import {
  useInvalidatePortfolio,
  useResearchOrderBookQuery,
  useResearchOverviewQuery,
  useTradeAccountsQuery,
} from '../../hooks/useAppQueries';
import type { OrderInput, StateResponse, TradePreviewResponse } from '../../types/api';
import { directionColor, fmtMoney, fmtPct, fmtPrice, fmtQty } from '../../utils/format';
import { isValidTickerSyntax } from '../../utils/fuzzySearch';
import { Badge, Button, DeltaPill, IconButton } from '../ui/Primitives';
import { SymbolSearchInput } from '../ui/SymbolSearchInput';

function formatTickInput(px: number): string {
  if (!Number.isFinite(px) || px <= 0) return '';
  return px < 1 ? px.toFixed(4) : px.toFixed(2);
}

function roundTickPrice(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return 0;
  return px < 1 ? Math.round(px * 10000) / 10000 : Math.round(px * 100) / 100;
}

export interface TradeDraft {
  symbol?: string;
  side?: 'BUY' | 'SELL';
  account_hash?: string;
  order_mode?: 'SHARES' | 'DOLLARS';
  quantity?: number;
  cash_amount?: number;
  order_type?: 'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT';
  session?: 'NORMAL' | 'AM' | 'PM' | 'SEAMLESS';
  duration?: 'DAY' | 'GOOD_TILL_CANCEL';
  price?: number;
  stop_price?: number;
  replace_order_id?: string;
}

export const OrderTicketDrawer: React.FC<{
  open: boolean;
  draft: TradeDraft | null;
  state?: StateResponse;
  onClose: () => void;
}> = ({ open, draft, state, onClose }) => {
  const { privacy, toast } = usePreferences();
  const invalidate = useInvalidatePortfolio();
  const { data: acctsData, isLoading: acctsLoading } = useTradeAccountsQuery(open);
  const accounts = useMemo(() => acctsData?.accounts ?? [], [acctsData]);

  const [accountHash, setAccountHash] = useState('');
  const [symbol, setSymbol] = useState('NVDA');
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [orderMode, setOrderMode] = useState<'SHARES' | 'DOLLARS'>('SHARES');
  const [quantity, setQuantity] = useState('1');
  const [cashAmount, setCashAmount] = useState('500');
  const [usdCalcInput, setUsdCalcInput] = useState('1000');
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT'>('MARKET');
  const [session, setSession] = useState<'NORMAL' | 'AM' | 'PM' | 'SEAMLESS'>('NORMAL');
  const [duration, setDuration] = useState<'DAY' | 'GOOD_TILL_CANCEL'>('DAY');
  const [price, setPrice] = useState('');
  const [stopPrice, setStopPrice] = useState('');
  const [replaceId, setReplaceId] = useState('');

  const [preview, setPreview] = useState<TradePreviewResponse | null>(null);
  const [previewSecsLeft, setPreviewSecsLeft] = useState(0);
  const [busy, setBusy] = useState<'preview' | 'submit' | null>(null);
  const [errMsg, setErrMsg] = useState('');
  const [idemKey, setIdemKey] = useState('');
  const autofilledPriceRef = useRef(false);

  const defaultSymbolRef = useRef('NVDA');
  defaultSymbolRef.current = (state?.portfolio?.positions?.[0]?.symbol || 'NVDA').toUpperCase();

  useEffect(() => {
    if (!open) return;
    autofilledPriceRef.current = Boolean(draft?.price);
    setPreview(null);
    setErrMsg('');
    setSymbol((draft?.symbol || defaultSymbolRef.current).toUpperCase());
    setSide(draft?.side || 'BUY');
    setOrderMode(draft?.order_mode || 'SHARES');
    setQuantity(draft?.quantity ? String(draft.quantity) : '1');
    setCashAmount(draft?.cash_amount ? String(draft.cash_amount) : '500');
    setOrderType(draft?.order_type || 'MARKET');
    setSession(draft?.session || 'NORMAL');
    setDuration(draft?.duration || 'DAY');
    setPrice(draft?.price ? String(draft.price) : '');
    setStopPrice(draft?.stop_price ? String(draft.stop_price) : '');
    setReplaceId(draft?.replace_order_id || '');
    setAccountHash(draft?.account_hash || '');
    setIdemKey(crypto.randomUUID ? crypto.randomUUID() : `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  }, [open, draft]);

  useEffect(() => {
    if (!preview) {
      setPreviewSecsLeft(0);
      return;
    }
    setPreviewSecsLeft(180);
    const id = window.setInterval(() => {
      setPreviewSecsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [preview]);

  useEffect(() => {
    if (!accountHash && accounts.length > 0) {
      setAccountHash(accounts[0].account_hash);
    }
  }, [accounts, accountHash]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  const cleanSym = symbol.trim().toUpperCase();
  const validTicker = isValidTickerSyntax(cleanSym);
  const { data: bookData } = useResearchOrderBookQuery(cleanSym, open && validTicker);

  const matchedAcct = accounts.find((a) => a.account_hash === accountHash);
  const explicitAcctMissing = Boolean(accountHash) && accounts.length > 0 && !matchedAcct;
  const selectedAcct = matchedAcct ?? (!accountHash ? accounts[0] : undefined);
  const allowFractional = Boolean(selectedAcct?.capabilities?.fractional_shares);
  const allowDollars = Boolean(selectedAcct?.capabilities?.dollar_orders);
  const heldInAcct = selectedAcct ? (selectedAcct.positions[cleanSym] ?? 0) : 0;

  // Automatically revert from DOLLARS to SHARES & clamp fractional qty when switching to whole-share broker
  useEffect(() => {
    if (!allowDollars && orderMode === 'DOLLARS') {
      setOrderMode('SHARES');
    }
    if (!allowFractional && orderMode === 'SHARES') {
      const qNum = Number(quantity);
      if (Number.isFinite(qNum) && qNum > 0 && Math.abs(qNum - Math.round(qNum)) > 1e-6) {
        setQuantity(String(Math.max(1, Math.floor(qNum))));
      }
    }
  }, [allowDollars, allowFractional, orderMode, quantity]);

  const matchedPos = useMemo(
    () => state?.portfolio?.positions?.find((p) => p.symbol === cleanSym),
    [state?.portfolio?.positions, cleanSym]
  );

  const { data: overviewData } = useResearchOverviewQuery(cleanSym, open && validTicker && !matchedPos);

  const quotePrice = useMemo(() => {
    if (matchedPos?.last_price && matchedPos.last_price > 0) return matchedPos.last_price;
    const ovLast = overviewData?.quote?.last ?? overviewData?.quote?.prev_close;
    if (ovLast && ovLast > 0) return ovLast;
    return bookData?.bids?.[0]?.price ?? bookData?.asks?.[0]?.price ?? 0;
  }, [matchedPos, overviewData, bookData]);

  const quoteChangePct = useMemo(() => {
    if (matchedPos?.day_change_pct !== undefined && matchedPos.day_change_pct !== null) {
      return matchedPos.day_change_pct;
    }
    const last = overviewData?.quote?.last;
    const prev = overviewData?.quote?.prev_close;
    if (last && prev && prev > 0) {
      return ((last - prev) / prev) * 100;
    }
    return undefined;
  }, [matchedPos, overviewData]);

  const symbolDisplayName = matchedPos?.cn_name || matchedPos?.description || overviewData?.profile?.name || '';

  // Autofill limit price once per ticket/order-type change without overriding manual clears
  useEffect(() => {
    if (open && !autofilledPriceRef.current && !price && quotePrice > 0 && (orderType === 'LIMIT' || orderType === 'STOP_LIMIT')) {
      autofilledPriceRef.current = true;
      setPrice(formatTickInput(quotePrice));
    }
  }, [open, quotePrice, orderType, price]);

  const refEstPrice = Number(price) > 0 ? Number(price) : quotePrice;
  const fallbackSpread = quotePrice > 0 && quotePrice < 1 ? 0.001 : 0.02;
  const bestBid =
    bookData?.bids?.[0]?.price ??
    (quotePrice > 0 ? roundTickPrice(Math.max(0.0001, quotePrice - fallbackSpread)) : 0);
  const bestAsk =
    bookData?.asks?.[0]?.price ?? (quotePrice > 0 ? roundTickPrice(quotePrice + fallbackSpread) : 0);
  const midPx = bestBid > 0 && bestAsk > 0 ? roundTickPrice((bestBid + bestAsk) / 2) : quotePrice;

  const estSharesFromCash =
    refEstPrice > 0 && Number(cashAmount) > 0 ? Math.round((Number(cashAmount) / refEstPrice) * 10000) / 10000 : 0;

  const estNotionalFromShares =
    refEstPrice > 0 && Number(quantity) > 0 ? Number(quantity) * refEstPrice : 0;

  const schwabCalcWholeShares =
    refEstPrice > 0 && Number(usdCalcInput) > 0 ? Math.floor(Number(usdCalcInput) / refEstPrice) : 0;

  if (!open) return null;

  const buildOrderInput = (): OrderInput => ({
    account_hash: selectedAcct?.account_hash || accountHash,
    symbol: cleanSym,
    side,
    order_mode: orderMode,
    quantity: orderMode === 'SHARES' ? Number(quantity) : 0,
    cash_amount: orderMode === 'DOLLARS' ? Number(cashAmount) : null,
    order_type: orderType,
    session,
    duration,
    price: orderType === 'LIMIT' || orderType === 'STOP_LIMIT' ? Number(price) : null,
    stop_price: orderType === 'STOP' || orderType === 'STOP_LIMIT' ? Number(stopPrice) : null,
    replace_order_id: replaceId || undefined,
  });

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (explicitAcctMissing) {
      setErrMsg('目标交易账户未找到或已离线，请手动确认交易账户');
      return;
    }
    setErrMsg('');
    setBusy('preview');
    try {
      const res = await api.tradePreview(buildOrderInput());
      setPreview(res);
      if (res.rejects && res.rejects.length > 0) {
        toast('预检未通过：风控或券商规则拦截，请查看拒绝原因', 'warning');
      } else {
        toast('订单预检通过，请核对费用、购买力与税批影响后提交', 'info');
      }
    } catch (err) {
      setPreview(null);
      setErrMsg(err instanceof ApiError ? err.message : '预检失败');
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = async () => {
    if (!preview || (preview.rejects?.length ?? 0) > 0 || previewSecsLeft <= 0 || explicitAcctMissing) return;
    setErrMsg('');
    setBusy('submit');
    try {
      const payload = {
        ...buildOrderInput(),
        preview_token: preview.preview_token,
        idempotency_key: idemKey,
      };
      const res = replaceId
        ? await api.tradeReplaceOrder(replaceId, payload)
        : await api.tradePlaceOrder(payload);
      invalidate();
      toast(
        res.duplicate
          ? `幂等命中：已返回既有委托 ${res.order.order_id}`
          : `委托 ${res.order.order_id} 已提交（${res.order.status_label}）`,
        'success'
      );
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        setPreview(null);
        setIdemKey(crypto.randomUUID ? crypto.randomUUID() : `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`);
      }
      setErrMsg(err instanceof ApiError ? err.message : '下单失败');
    } finally {
      setBusy(null);
    }
  };

  const invalidatePrev = () => setPreview(null);

  const drawer = (
    <div
      className="anim-fade fixed inset-0 z-[60] flex items-end sm:items-stretch sm:justify-end bg-black/60 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="anim-sheet popover-surface w-full h-[96dvh] sm:h-dvh sm:max-w-[488px] rounded-t-[28px] sm:rounded-none sm:rounded-l-[24px] flex flex-col overflow-hidden"
        style={{ backgroundColor: 'var(--surface)' }}
      >
        {/* Mobile grabber */}
        <div className="flex justify-center pt-2.5 pb-0.5 sm:hidden shrink-0">
          <span className="h-1 w-10 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
        </div>

        {/* Sticky Header */}
        <div
          className="shrink-0 px-5 py-3.5 flex items-center justify-between gap-3"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="text-[16px] font-bold tracking-tight truncate">
              {replaceId ? `改单 ${replaceId}` : '智能交易工单'}
            </h2>
            <Badge dot tone={state?.status?.trading?.live ? 'danger' : 'info'}>
              {state?.status?.trading?.live ? '实盘 LIVE' : state?.status?.trading?.dry_run ? '演练 DRY-RUN' : '沙盒 MOCK'}
            </Badge>
          </div>
          <IconButton label="关闭交易面板" size="sm" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>

        <form onSubmit={handlePreview} className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 text-[13px]">
            {/* Big Buy / Sell Toggle using market-buy / market-sell */}
            <div
              className="grid grid-cols-2 gap-1.5 rounded-2xl p-1.5"
              style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <Button
                type="button"
                size="lg"
                variant={side === 'BUY' ? 'market-buy' : 'ghost'}
                disabled={Boolean(replaceId)}
                onClick={() => {
                  setSide('BUY');
                  invalidatePrev();
                }}
                className="h-11 rounded-xl text-[14px] font-bold"
              >
                <ArrowUpRight className="h-4 w-4" />
                买入 BUY
              </Button>
              <Button
                type="button"
                size="lg"
                variant={side === 'SELL' ? 'market-sell' : 'ghost'}
                disabled={Boolean(replaceId)}
                onClick={() => {
                  setSide('SELL');
                  invalidatePrev();
                }}
                className="h-11 rounded-xl text-[14px] font-bold"
              >
                <ArrowDownRight className="h-4 w-4" />
                卖出 SELL
              </Button>
            </div>

            {/* Symbol Search + Live Quote Hero Strip */}
            <div
              className="rounded-2xl p-3.5 sm:p-4 space-y-3"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  美股/ETF（支持中文搜索）
                </label>
                {symbolDisplayName ? (
                  <span className="text-xs truncate max-w-[180px]" style={{ color: 'var(--text-muted)' }}>
                    {symbolDisplayName}
                  </span>
                ) : null}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex-1 min-w-0">
                  <SymbolSearchInput
                    size="md"
                    showSearchIcon={true}
                    disabled={Boolean(replaceId)}
                    value={symbol}
                    onChange={(v) => {
                      setSymbol(v);
                      invalidatePrev();
                    }}
                    onSelect={(sym) => {
                      setSymbol(sym);
                      setPrice('');
                      invalidatePrev();
                    }}
                    positions={state?.portfolio?.positions ?? []}
                    placeholder="NVDA / 爱奇艺 / 拼音"
                    inputClassName="num font-bold tracking-tight"
                  />
                </div>

                <div className="flex items-baseline justify-between sm:justify-end gap-2.5 shrink-0 px-0.5 sm:px-0">
                  <div className="num text-[24px] font-semibold tracking-tight leading-none">
                    {quotePrice > 0 ? fmtPrice(quotePrice) : '—'}
                  </div>
                  {quoteChangePct !== undefined && (
                    <DeltaPill value={quoteChangePct} text={fmtPct(quoteChangePct)} />
                  )}
                </div>
              </div>

              {(bestBid > 0 || bestAsk > 0 || heldInAcct > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11.5px]">
                  <div className="flex items-center gap-2 num">
                    {bestBid > 0 && (
                      <span style={{ color: 'var(--text-muted)' }}>
                        买一 <strong style={{ color: 'var(--market-up)' }}>{fmtPrice(bestBid)}</strong>
                      </span>
                    )}
                    {bestAsk > 0 && (
                      <span style={{ color: 'var(--text-muted)' }}>
                        卖一 <strong style={{ color: 'var(--market-down)' }}>{fmtPrice(bestAsk)}</strong>
                      </span>
                    )}
                  </div>
                  <span className="num" style={{ color: 'var(--text-muted)' }}>
                    当前账户持仓 <strong style={{ color: 'var(--text)' }}>{fmtQty(heldInAcct, privacy)} 股</strong>
                  </span>
                </div>
              )}
            </div>

            {/* Account Selector & Broker Capability Card */}
            <div
              className="rounded-2xl p-3.5 sm:p-4 space-y-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                  <Wallet className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  交易账户
                </label>
                {selectedAcct && (
                  <span className="num text-xs" style={{ color: 'var(--text-muted)' }}>
                    购买力 <strong style={{ color: 'var(--text)' }}>{fmtMoney(selectedAcct.buying_power, privacy)}</strong> · 可卖{' '}
                    <strong style={{ color: 'var(--text)' }}>{fmtQty(heldInAcct, privacy)}</strong> 股
                  </span>
                )}
              </div>

              <select
                disabled={acctsLoading || Boolean(replaceId)}
                value={selectedAcct?.account_hash || ''}
                onChange={(e) => {
                  setAccountHash(e.target.value);
                  invalidatePrev();
                }}
                className="field text-[13px] font-medium cursor-pointer disabled:opacity-50"
              >
                {explicitAcctMissing && (
                  <option value="">请选择有效交易账户（原账户不可用）</option>
                )}
                {accounts.map((a) => (
                  <option key={a.account_hash} value={a.account_hash}>
                    {a.account} · {a.broker_label} ({a.capabilities?.fractional_shares ? '支持碎股 / 按金额' : '仅整股'})
                  </option>
                ))}
              </select>

              {explicitAcctMissing && (
                <div
                  role="alert"
                  className="rounded-xl px-3 py-2 text-xs font-medium"
                  style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
                >
                  指定账户当前不在线，请重新选择交易账户以避免跨券商误下单。
                </div>
              )}

              {selectedAcct?.capabilities && (
                <div
                  className="rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-xs font-medium"
                  style={{
                    backgroundColor: allowFractional ? 'var(--status-success-soft)' : 'var(--status-warning-soft)',
                    color: allowFractional ? 'var(--status-success)' : 'var(--status-warning)',
                  }}
                >
                  <span>{selectedAcct.capabilities.note}</span>
                </div>
              )}
            </div>

            {/* Order Mode Toggle: SHARES vs DOLLARS (Schwab whole-share vs IBKR fractional+notional) */}
            <div
              className="rounded-2xl p-3.5 sm:p-4 space-y-3"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  数量计量方式
                </span>
                <div
                  className="inline-flex rounded-full p-[3px] gap-0.5"
                  style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOrderMode('SHARES');
                      invalidatePrev();
                    }}
                    style={
                      orderMode === 'SHARES'
                        ? {
                            backgroundColor: 'var(--surface-raised)',
                            color: 'var(--text)',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                          }
                        : { color: 'var(--text-muted)' }
                    }
                    className="rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-all"
                  >
                    按股数 ({allowFractional ? '支持碎股' : '整股'})
                  </button>
                  <button
                    type="button"
                    disabled={!allowDollars}
                    title={
                      allowDollars
                        ? '盈透直接按美元金额委托'
                        : '当前券商（Schwab API）仅支持整股，请使用下方整股换算器或切换 IBKR 账户'
                    }
                    onClick={() => {
                      setOrderMode('DOLLARS');
                      invalidatePrev();
                    }}
                    style={
                      orderMode === 'DOLLARS'
                        ? {
                            backgroundColor: 'var(--surface-raised)',
                            color: 'var(--text)',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                          }
                        : { color: 'var(--text-muted)' }
                    }
                    className="rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    按金额 USD
                  </button>
                </div>
              </div>

              {orderMode === 'SHARES' ? (
                <div className="space-y-3">
                  <div
                    className="flex items-center justify-between gap-3 rounded-2xl px-4 h-14"
                    style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <input
                      type="number"
                      required
                      min={allowFractional ? 0.0001 : 1}
                      step={allowFractional ? '0.0001' : '1'}
                      value={quantity}
                      onChange={(e) => {
                        setQuantity(e.target.value);
                        invalidatePrev();
                      }}
                      className="num w-full bg-transparent text-[26px] font-semibold tracking-tight outline-none"
                    />
                    <div className="text-right shrink-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                        股
                      </div>
                      {estNotionalFromShares > 0 && (
                        <div className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          ≈ {fmtMoney(estNotionalFromShares, privacy)}
                        </div>
                      )}
                    </div>
                  </div>

                  {side === 'SELL' && heldInAcct > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs mr-1" style={{ color: 'var(--text-muted)' }}>
                        快捷比例：
                      </span>
                      {[0.25, 0.5, 1].map((ratio) => {
                        const qVal = allowFractional
                          ? Math.round(heldInAcct * ratio * 10000) / 10000
                          : Math.floor(heldInAcct * ratio);
                        return (
                          <button
                            key={ratio}
                            type="button"
                            disabled={qVal <= 0}
                            onClick={() => {
                              setQuantity(String(qVal));
                              invalidatePrev();
                            }}
                            className="press rounded-full h-8 px-3.5 text-xs font-semibold cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40"
                            style={{
                              backgroundColor: 'var(--surface)',
                              boxShadow: 'inset 0 0 0 1px var(--border)',
                            }}
                          >
                            {ratio === 1 ? '全仓' : `${ratio * 100}%`}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Inline USD -> Whole Share Calculator for Schwab */}
                  {!allowDollars && (
                    <div
                      className="rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                      style={{ backgroundColor: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Calculator className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                        <span style={{ color: 'var(--text-muted)' }}>预算换算：</span>
                        <input
                          type="number"
                          min="1"
                          value={usdCalcInput}
                          onChange={(e) => setUsdCalcInput(e.target.value)}
                          className="num h-8 w-24 rounded-lg px-2.5 text-xs font-semibold outline-none"
                          style={{ backgroundColor: 'var(--surface-inset)', border: '1px solid var(--border)' }}
                        />
                        <span className="num">
                          USD ≈ <strong>{schwabCalcWholeShares}</strong> 整股
                        </span>
                      </div>
                      {schwabCalcWholeShares > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setQuantity(String(schwabCalcWholeShares));
                            invalidatePrev();
                          }}
                          className="press rounded-full h-7 px-3 text-xs font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          填入
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div
                    className="flex items-center justify-between gap-2 rounded-2xl px-4 h-14"
                    style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <span className="num text-[22px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      $
                    </span>
                    <input
                      type="number"
                      required
                      min="1"
                      step="0.01"
                      value={cashAmount}
                      onChange={(e) => {
                        setCashAmount(e.target.value);
                        invalidatePrev();
                      }}
                      className="num flex-1 bg-transparent text-[26px] font-semibold tracking-tight outline-none"
                    />
                    <span className="num text-xs font-medium shrink-0" style={{ color: 'var(--text-muted)' }}>
                      ≈ {fmtQty(estSharesFromCash, privacy)} 股
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[100, 500, 1000, 2500].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setCashAmount(String(amt));
                          invalidatePrev();
                        }}
                        className="press num rounded-full h-8 px-3.5 text-xs font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                        style={{ backgroundColor: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        ${amt.toLocaleString('en-US')}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Order Type / Session / Duration / Limit & Stop Prices */}
            <div
              className="rounded-2xl p-3.5 sm:p-4 space-y-3"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                    委托类型
                  </label>
                  <select
                    value={orderType}
                    onChange={(e) => {
                      setOrderType(e.target.value as typeof orderType);
                      invalidatePrev();
                    }}
                    className="field text-[13px] font-medium cursor-pointer"
                  >
                    <option value="MARKET">市价 MARKET</option>
                    <option value="LIMIT">限价 LIMIT</option>
                    <option value="STOP">止损 STOP</option>
                    <option value="STOP_LIMIT">止损限价</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                    交易时段
                  </label>
                  <select
                    value={session}
                    onChange={(e) => {
                      setSession(e.target.value as typeof session);
                      invalidatePrev();
                    }}
                    className="field text-[13px] font-medium cursor-pointer"
                  >
                    <option value="NORMAL">盘中 NORMAL</option>
                    <option value="AM">盘前 AM</option>
                    <option value="PM">盘后 PM</option>
                    <option value="SEAMLESS">全时段 SEAMLESS</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                    有效期
                  </label>
                  <select
                    value={duration}
                    onChange={(e) => {
                      setDuration(e.target.value as typeof duration);
                      invalidatePrev();
                    }}
                    className="field text-[13px] font-medium cursor-pointer"
                  >
                    <option value="DAY">当日有效 DAY</option>
                    <option value="GOOD_TILL_CANCEL">撤前有效 GTC</option>
                  </select>
                </div>
              </div>

              {(orderType === 'LIMIT' || orderType === 'STOP_LIMIT') && (
                <div className="pt-1 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      限价 (USD)
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {bestBid > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPrice(formatTickInput(bestBid));
                            invalidatePrev();
                          }}
                          className="press num rounded-full px-2.5 py-1 text-[11.5px] font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--market-up-soft)', color: 'var(--market-up)' }}
                        >
                          买一 {fmtPrice(bestBid)}
                        </button>
                      )}
                      {midPx > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPrice(formatTickInput(midPx));
                            invalidatePrev();
                          }}
                          className="press num rounded-full px-2.5 py-1 text-[11.5px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor: 'var(--surface)',
                            color: 'var(--text-secondary)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }}
                        >
                          中间 {fmtPrice(midPx)}
                        </button>
                      )}
                      {bestAsk > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPrice(formatTickInput(bestAsk));
                            invalidatePrev();
                          }}
                          className="press num rounded-full px-2.5 py-1 text-[11.5px] font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--market-down-soft)', color: 'var(--market-down)' }}
                        >
                          卖一 {fmtPrice(bestAsk)}
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="number"
                    required
                    step="any"
                    min="0.0001"
                    value={price}
                    onChange={(e) => {
                      setPrice(e.target.value);
                      invalidatePrev();
                    }}
                    className="field num h-11 text-[16px] font-semibold"
                  />
                </div>
              )}

              {(orderType === 'STOP' || orderType === 'STOP_LIMIT') && (
                <div className="pt-1 space-y-1.5">
                  <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    止损触发价 (Stop Price)
                  </label>
                  <input
                    type="number"
                    required
                    step="any"
                    min="0.0001"
                    value={stopPrice}
                    onChange={(e) => {
                      setStopPrice(e.target.value);
                      invalidatePrev();
                    }}
                    className="field num h-11 text-[16px] font-semibold"
                  />
                </div>
              )}
            </div>

            {errMsg && (
              <div
                role="alert"
                className="rounded-2xl px-4 py-3 flex items-start gap-2.5 text-[12.5px] font-medium"
                style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{errMsg}</span>
              </div>
            )}

            {/* Step 2 Preview Card (Buying Power + HIFO Sell Impact) */}
            {preview && (
              <div
                className="hero-surface rounded-2xl p-4 space-y-3.5"
                style={{ boxShadow: 'inset 0 0 0 1px var(--accent), var(--shadow-card)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[13.5px] font-bold flex items-center gap-1.5"
                    style={{
                      color:
                        (preview.rejects?.length ?? 0) > 0 || previewSecsLeft <= 0
                          ? 'var(--status-danger)'
                          : 'var(--accent)',
                    }}
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {previewSecsLeft > 0 ? `预检确认单（${previewSecsLeft}s 有效）` : '预检令牌已过期，请重新预检'}
                  </span>
                  <Badge tone="accent">{preview.broker_label}</Badge>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div
                    className="rounded-xl p-2.5"
                    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      预估成交股数
                    </div>
                    <div className="num text-[15px] font-semibold mt-0.5">{fmtQty(preview.estimated_shares, privacy)} 股</div>
                  </div>
                  <div
                    className="rounded-xl p-2.5"
                    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      预估委托金额
                    </div>
                    <div className="num text-[15px] font-semibold mt-0.5">{fmtMoney(preview.estimated_notional, privacy)}</div>
                  </div>
                  <div
                    className="rounded-xl p-2.5"
                    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      购买力变化
                    </div>
                    <div className="num text-[12.5px] font-semibold mt-0.5 truncate">
                      {fmtMoney(preview.buying_power_before, privacy)} → {fmtMoney(preview.buying_power_after, privacy)}
                    </div>
                  </div>
                  <div
                    className="rounded-xl p-2.5"
                    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      预估佣金/费率
                    </div>
                    <div className="num text-[14px] font-semibold mt-0.5">
                      {fmtMoney(preview.estimated_commission + preview.estimated_fees, privacy)}
                    </div>
                  </div>
                </div>

                {/* HIFO Tax-Lot Matching Impact on SELL */}
                {preview.hifo_preview && preview.hifo_preview.lots.length > 0 && (
                  <div className="pt-2.5 space-y-2" style={{ borderTop: '1px solid var(--border)' }}>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold flex items-center gap-1.5">
                        <Layers className="h-3.5 w-3.5" style={{ color: 'var(--status-warning)' }} />
                        HIFO 税务批次抵扣预演
                      </span>
                      <span
                        className="num font-bold"
                        style={{ color: directionColor(preview.hifo_preview.est_realized_pl) }}
                      >
                        预计已实现 {fmtMoney(preview.hifo_preview.est_realized_pl, privacy, true)} (
                        {fmtPct(preview.hifo_preview.est_realized_pct)})
                      </span>
                    </div>
                    <div className="space-y-1.5 max-h-36 overflow-y-auto">
                      {preview.hifo_preview.lots.map((l) => (
                        <div
                          key={l.lot_id}
                          className="flex items-center justify-between gap-2 text-xs num px-3 py-2 rounded-xl"
                          style={{ backgroundColor: 'var(--surface-subtle)' }}
                        >
                          <span className="flex items-center gap-1.5">
                            <span>{l.open_date}</span>
                            <Badge tone={l.term === 'LONG' ? 'info' : 'neutral'}>
                              {l.term === 'LONG' ? '长期' : '短期'}
                            </Badge>
                          </span>
                          <span>
                            {fmtQty(l.quantity, privacy)}股 @ {fmtPrice(l.unit_cost, privacy)}
                          </span>
                          <span className="font-semibold" style={{ color: directionColor(l.realized_pl) }}>
                            {fmtMoney(l.realized_pl, privacy, true)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {preview.rejects && preview.rejects.length > 0 && (
                  <div
                    role="alert"
                    className="rounded-xl px-3 py-2 text-xs flex items-start gap-2 font-medium"
                    style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{preview.rejects.join('；')}</span>
                  </div>
                )}

                {preview.warnings.length > 0 && (
                  <div
                    className="rounded-xl px-3 py-2 text-xs flex items-start gap-2"
                    style={{ backgroundColor: 'var(--status-warning-soft)', color: 'var(--status-warning)' }}
                  >
                    <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{preview.warnings.join('；')}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Sticky Footer Action Buttons */}
          <div
            className="shrink-0 px-4 sm:px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+14px)] sm:pb-4 flex items-center gap-2.5"
            style={{ backgroundColor: 'var(--surface)', borderTop: '1px solid var(--border)' }}
          >
            <Button
              type="submit"
              size="lg"
              variant={preview ? 'secondary' : 'primary'}
              className="flex-1"
              loading={busy === 'preview'}
              disabled={accounts.length === 0 || Boolean(explicitAcctMissing)}
            >
              {preview ? '重新预检' : '1. 执行预检 Preview'}
            </Button>
            {preview && (
              <Button
                type="button"
                size="lg"
                variant={side === 'BUY' ? 'market-buy' : 'market-sell'}
                className="flex-1"
                loading={busy === 'submit'}
                disabled={(preview.rejects?.length ?? 0) > 0 || previewSecsLeft <= 0 || Boolean(explicitAcctMissing)}
                onClick={handleSubmit}
              >
                2. 确认提交 {side === 'BUY' ? '买入' : '卖出'}
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer;
};
