import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, AlertTriangle, Calculator, CheckCircle2, Layers } from 'lucide-react';
import { api, ApiError } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import { useInvalidatePortfolio, useResearchOrderBookQuery, useTradeAccountsQuery } from '../../hooks/useAppQueries';
import type { OrderInput, StateResponse, TradePreviewResponse } from '../../types/api';
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from '../../utils/format';
import { isValidTickerSyntax } from '../../utils/fuzzySearch';
import { Badge, Button } from '../ui/Primitives';
import { SymbolSearchInput } from '../ui/SymbolSearchInput';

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
  const { toast } = usePreferences();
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
  const [busy, setBusy] = useState<'preview' | 'submit' | null>(null);
  const [errMsg, setErrMsg] = useState('');
  const [idemKey, setIdemKey] = useState('');

  const defaultSymbolRef = useRef('NVDA');
  defaultSymbolRef.current = (state?.portfolio?.positions?.[0]?.symbol || 'NVDA').toUpperCase();

  useEffect(() => {
    if (!open) return;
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
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const cleanSym = symbol.trim().toUpperCase();
  const validTicker = isValidTickerSyntax(cleanSym);
  const { data: bookData } = useResearchOrderBookQuery(cleanSym, open && validTicker);

  const selectedAcct = accounts.find((a) => a.account_hash === accountHash) ?? accounts[0];
  const allowFractional = Boolean(selectedAcct?.capabilities?.fractional_shares);
  const allowDollars = Boolean(selectedAcct?.capabilities?.dollar_orders);
  const heldInAcct = selectedAcct ? (selectedAcct.positions[cleanSym] ?? 0) : 0;

  // Automatically revert from DOLLARS to SHARES if user switches to Schwab account
  useEffect(() => {
    if (!allowDollars && orderMode === 'DOLLARS') {
      setOrderMode('SHARES');
    }
  }, [allowDollars, orderMode]);

  const quotePrice = useMemo(() => {
    const posMatch = state?.portfolio?.positions?.find((p) => p.symbol === cleanSym);
    return posMatch?.last_price ?? bookData?.bids?.[0]?.price ?? 0;
  }, [state?.portfolio?.positions, cleanSym, bookData]);

  // Autofill limit price from quote if empty on open
  useEffect(() => {
    if (open && !price && quotePrice > 0 && (orderType === 'LIMIT' || orderType === 'STOP_LIMIT')) {
      setPrice(quotePrice.toFixed(2));
    }
  }, [open, quotePrice, orderType, price]);

  const refEstPrice = Number(price) > 0 ? Number(price) : quotePrice;
  const bestBid = bookData?.bids?.[0]?.price ?? (quotePrice > 0 ? Math.round((quotePrice - 0.02) * 100) / 100 : 0);
  const bestAsk = bookData?.asks?.[0]?.price ?? (quotePrice > 0 ? Math.round((quotePrice + 0.02) * 100) / 100 : 0);
  const midPx = bestBid > 0 && bestAsk > 0 ? Math.round(((bestBid + bestAsk) / 2) * 100) / 100 : quotePrice;

  const estSharesFromCash =
    refEstPrice > 0 && Number(cashAmount) > 0 ? Math.round((Number(cashAmount) / refEstPrice) * 10000) / 10000 : 0;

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
    setErrMsg('');
    setBusy('preview');
    try {
      const res = await api.tradePreview(buildOrderInput());
      setPreview(res);
      toast('订单预检通过，请核对费用、购买力与税批影响后提交', 'info');
    } catch (err) {
      setPreview(null);
      setErrMsg(err instanceof ApiError ? err.message : '预检失败');
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = async () => {
    if (!preview) return;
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
      setErrMsg(err instanceof ApiError ? err.message : '下单失败');
    } finally {
      setBusy(null);
    }
  };

  const invalidatePrev = () => setPreview(null);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-lg h-full overflow-y-auto popover-surface flex flex-col"
        style={{ backgroundColor: 'var(--surface)', borderLeft: '1px solid var(--border-strong)' }}
      >
        {/* Header */}
        <div
          className="sticky top-0 z-10 px-5 py-3.5 flex items-center justify-between"
          style={{ backgroundColor: 'var(--surface)', borderBottom: '1px solid var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold">{replaceId ? `改单 ${replaceId}` : '智能交易工单'}</h2>
            <Badge tone={state?.status?.trading?.live ? 'danger' : 'info'}>
              {state?.status?.trading?.live ? '实盘 LIVE' : state?.status?.trading?.dry_run ? '演练 DRY-RUN' : '沙盒 MOCK'}
            </Badge>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭交易面板"
            className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handlePreview} className="p-5 space-y-4 flex-1 text-xs">
          {/* Account selector & capability banner */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="font-semibold">交易账户</label>
              {selectedAcct && (
                <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  购买力 {fmtMoney(selectedAcct.buying_power)} · 可卖 {fmtQty(heldInAcct)} 股
                </span>
              )}
            </div>
            <select
              disabled={acctsLoading || Boolean(replaceId)}
              value={selectedAcct?.account_hash || accountHash}
              onChange={(e) => {
                setAccountHash(e.target.value);
                invalidatePrev();
              }}
              className="h-9 w-full rounded-xl px-3 outline-none text-xs"
              style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
            >
              {accounts.map((a) => (
                <option key={a.account_hash} value={a.account_hash}>
                  {a.account} · {a.broker_label} ({a.capabilities?.fractional_shares ? '支持碎股 / 按金额' : '仅整股'})
                </option>
              ))}
            </select>

            {selectedAcct?.capabilities && (
              <div
                className="mt-1.5 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                style={{
                  backgroundColor: allowFractional ? 'var(--status-success-soft)' : 'var(--status-warning-soft)',
                  color: allowFractional ? 'var(--status-success)' : 'var(--status-warning)',
                }}
              >
                <span>{selectedAcct.capabilities.note}</span>
              </div>
            )}
          </div>

          {/* Symbol + Side */}
          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-6">
              <label className="block font-semibold mb-1">美股/ETF（支持中文搜索）</label>
              <SymbolSearchInput
                size="md"
                showSearchIcon={false}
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
                inputClassName="num font-bold"
              />
            </div>

            <div className="col-span-6">
              <label className="block font-semibold mb-1">交易方向</label>
              <div className="grid grid-cols-2 gap-1.5 h-9">
                <button
                  type="button"
                  disabled={Boolean(replaceId)}
                  onClick={() => { setSide('BUY'); invalidatePrev(); }}
                  style={
                    side === 'BUY'
                      ? { backgroundColor: 'var(--market-up)', color: '#fff' }
                      : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }
                  }
                  className="rounded-xl font-semibold cursor-pointer transition-opacity"
                >
                  买入 BUY
                </button>
                <button
                  type="button"
                  disabled={Boolean(replaceId)}
                  onClick={() => { setSide('SELL'); invalidatePrev(); }}
                  style={
                    side === 'SELL'
                      ? { backgroundColor: 'var(--market-down)', color: '#fff' }
                      : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }
                  }
                  className="rounded-xl font-semibold cursor-pointer transition-opacity"
                >
                  卖出 SELL
                </button>
              </div>
            </div>
          </div>

          {/* Order Mode Toggle: SHARES vs DOLLARS */}
          <div className="rounded-xl p-3 space-y-2.5" style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">数量计量方式</span>
              <div className="inline-flex rounded-lg p-0.5" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
                <button
                  type="button"
                  onClick={() => { setOrderMode('SHARES'); invalidatePrev(); }}
                  style={orderMode === 'SHARES' ? { backgroundColor: 'var(--accent)', color: '#fff' } : { color: 'var(--text-muted)' }}
                  className="rounded-md px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                >
                  按股数 ({allowFractional ? '支持碎股' : '整股'})
                </button>
                <button
                  type="button"
                  disabled={!allowDollars}
                  title={allowDollars ? '盈透直接按美元金额委托' : '当前券商（Schwab API）仅支持整股，请使用下方整股换算器或切换 IBKR 账户'}
                  onClick={() => { setOrderMode('DOLLARS'); invalidatePrev(); }}
                  style={orderMode === 'DOLLARS' ? { backgroundColor: 'var(--accent)', color: '#fff' } : { color: 'var(--text-muted)' }}
                  className="rounded-md px-2.5 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  按金额 USD
                </button>
              </div>
            </div>

            {orderMode === 'SHARES' ? (
              <div>
                <div className="flex items-center justify-between gap-2">
                  <input
                    type="number"
                    required
                    min={allowFractional ? 0.0001 : 1}
                    step={allowFractional ? '0.0001' : '1'}
                    value={quantity}
                    onChange={(e) => { setQuantity(e.target.value); invalidatePrev(); }}
                    className="num h-9 flex-1 rounded-xl px-3 font-semibold outline-none"
                    style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
                  />
                  {side === 'SELL' && heldInAcct > 0 && (
                    <div className="flex items-center gap-1">
                      {[0.25, 0.5, 1].map((ratio) => {
                        const qVal = allowFractional
                          ? Math.round(heldInAcct * ratio * 10000) / 10000
                          : Math.floor(heldInAcct * ratio);
                        return (
                          <button
                            key={ratio}
                            type="button"
                            disabled={qVal <= 0}
                            onClick={() => { setQuantity(String(qVal)); invalidatePrev(); }}
                            className="rounded-lg px-2 py-1.5 text-[11px] font-medium cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40"
                            style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                          >
                            {ratio === 1 ? '全仓' : `${ratio * 100}%`}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Inline USD -> Whole Share Calculator for Schwab */}
                {!allowDollars && (
                  <div className="mt-2 pt-2 flex flex-wrap items-center gap-2 text-[11px]" style={{ borderTop: '1px dashed var(--border)' }}>
                    <Calculator className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    <span style={{ color: 'var(--text-muted)' }}>预算换算：</span>
                    <input
                      type="number"
                      min="1"
                      value={usdCalcInput}
                      onChange={(e) => setUsdCalcInput(e.target.value)}
                      className="num h-6 w-20 rounded px-1.5 outline-none"
                      style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                    />
                    <span className="num">USD ≈ <strong>{schwabCalcWholeShares}</strong> 整股</span>
                    {schwabCalcWholeShares > 0 && (
                      <button
                        type="button"
                        onClick={() => { setQuantity(String(schwabCalcWholeShares)); invalidatePrev(); }}
                        className="rounded px-2 py-0.5 font-semibold cursor-pointer"
                        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        填入
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-2">
                  <span className="num font-bold text-sm">$</span>
                  <input
                    type="number"
                    required
                    min="1"
                    step="0.01"
                    value={cashAmount}
                    onChange={(e) => { setCashAmount(e.target.value); invalidatePrev(); }}
                    className="num h-9 flex-1 rounded-xl px-3 font-semibold outline-none"
                    style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-strong)' }}
                  />
                  <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    ≈ {fmtQty(estSharesFromCash)} 股
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                  {[100, 500, 1000, 2500].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => { setCashAmount(String(amt)); invalidatePrev(); }}
                      className="num rounded-lg px-2 py-1 text-[11px] cursor-pointer hover:bg-[var(--surface-hover)]"
                      style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                    >
                      ${amt}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Order Type / Session / Duration / Limit Price */}
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block font-semibold mb-1">委托类型</label>
              <select
                value={orderType}
                onChange={(e) => { setOrderType(e.target.value as typeof orderType); invalidatePrev(); }}
                className="h-9 w-full rounded-xl px-2 outline-none"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
              >
                <option value="MARKET">市价 MARKET</option>
                <option value="LIMIT">限价 LIMIT</option>
                <option value="STOP">止损 STOP</option>
                <option value="STOP_LIMIT">止损限价</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">交易时段</label>
              <select
                value={session}
                onChange={(e) => { setSession(e.target.value as typeof session); invalidatePrev(); }}
                className="h-9 w-full rounded-xl px-2 outline-none"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
              >
                <option value="NORMAL">盘中 NORMAL</option>
                <option value="AM">盘前 AM</option>
                <option value="PM">盘后 PM</option>
                <option value="SEAMLESS">全时段 SEAMLESS</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">有效期</label>
              <select
                value={duration}
                onChange={(e) => { setDuration(e.target.value as typeof duration); invalidatePrev(); }}
                className="h-9 w-full rounded-xl px-2 outline-none"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
              >
                <option value="DAY">当日有效 DAY</option>
                <option value="GOOD_TILL_CANCEL">撤前有效 GTC</option>
              </select>
            </div>
          </div>

          {(orderType === 'LIMIT' || orderType === 'STOP_LIMIT') && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold">限价 (USD)</label>
                <div className="flex items-center gap-1.5 text-[11px]">
                  {bestBid > 0 && (
                    <button
                      type="button"
                      onClick={() => { setPrice(bestBid.toFixed(2)); invalidatePrev(); }}
                      className="num rounded px-1.5 py-0.5 cursor-pointer hover:opacity-80"
                      style={{ backgroundColor: 'var(--market-up-soft)', color: 'var(--market-up)' }}
                    >
                      买一 {fmtPrice(bestBid)}
                    </button>
                  )}
                  {midPx > 0 && (
                    <button
                      type="button"
                      onClick={() => { setPrice(midPx.toFixed(2)); invalidatePrev(); }}
                      className="num rounded px-1.5 py-0.5 cursor-pointer hover:opacity-80"
                      style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                    >
                      中间 {fmtPrice(midPx)}
                    </button>
                  )}
                  {bestAsk > 0 && (
                    <button
                      type="button"
                      onClick={() => { setPrice(bestAsk.toFixed(2)); invalidatePrev(); }}
                      className="num rounded px-1.5 py-0.5 cursor-pointer hover:opacity-80"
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
                step="0.01"
                min="0.01"
                value={price}
                onChange={(e) => { setPrice(e.target.value); invalidatePrev(); }}
                className="num h-9 w-full rounded-xl px-3 font-semibold outline-none"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
              />
            </div>
          )}

          {(orderType === 'STOP' || orderType === 'STOP_LIMIT') && (
            <div>
              <label className="block font-semibold mb-1">止损触发价 (Stop Price)</label>
              <input
                type="number"
                required
                step="0.01"
                min="0.01"
                value={stopPrice}
                onChange={(e) => { setStopPrice(e.target.value); invalidatePrev(); }}
                className="num h-9 w-full rounded-xl px-3 font-semibold outline-none"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
              />
            </div>
          )}

          {errMsg && (
            <div
              className="rounded-xl p-3 flex items-start gap-2"
              style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errMsg}</span>
            </div>
          )}

          {/* Step 2 Preview Card (Buying Power + HIFO Sell Impact) */}
          {preview && (
            <div
              className="rounded-xl p-3.5 space-y-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--accent)' }}
            >
              <div className="flex items-center justify-between">
                <span className="font-bold flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                  <CheckCircle2 className="h-4 w-4" /> 预检确认单（180s 有效）
                </span>
                <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {preview.broker_label}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>预估成交股数：</span>
                  <strong className="num">{fmtQty(preview.estimated_shares)} 股</strong>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>预估委托金额：</span>
                  <strong className="num">{fmtMoney(preview.estimated_notional)}</strong>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>购买力变化：</span>
                  <span className="num">{fmtMoney(preview.buying_power_before)} → {fmtMoney(preview.buying_power_after)}</span>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>预估佣金/费率：</span>
                  <span className="num">{fmtMoney(preview.estimated_commission + preview.estimated_fees)}</span>
                </div>
              </div>

              {/* HIFO Tax-Lot Matching Impact on SELL */}
              {preview.hifo_preview && preview.hifo_preview.lots.length > 0 && (
                <div className="pt-2 space-y-1.5" style={{ borderTop: '1px solid var(--border)' }}>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold flex items-center gap-1">
                      <Layers className="h-3.5 w-3.5" style={{ color: 'var(--status-warning)' }} />
                      HIFO 税务批次抵扣预演
                    </span>
                    <span
                      className="num font-bold"
                      style={{
                        color: preview.hifo_preview.est_realized_pl >= 0 ? 'var(--market-up)' : 'var(--market-down)',
                      }}
                    >
                      预计已实现 {fmtMoney(preview.hifo_preview.est_realized_pl, false, true)} ({fmtPct(preview.hifo_preview.est_realized_pct)})
                    </span>
                  </div>
                  <div className="space-y-1 max-h-28 overflow-y-auto">
                    {preview.hifo_preview.lots.map((l) => (
                      <div key={l.lot_id} className="flex items-center justify-between text-[10px] num px-2 py-1 rounded" style={{ backgroundColor: 'var(--surface)' }}>
                        <span>{l.open_date} · {l.term === 'LONG' ? '长期' : '短期'}</span>
                        <span>{fmtQty(l.quantity)}股 @ {fmtPrice(l.unit_cost)}</span>
                        <span style={{ color: l.realized_pl >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
                          {fmtMoney(l.realized_pl, false, true)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {preview.warnings.length > 0 && (
                <p className="text-[11px]" style={{ color: 'var(--status-warning)' }}>
                  {preview.warnings.join('；')}
                </p>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-2 flex items-center gap-2">
            <Button type="submit" variant="secondary" className="flex-1" loading={busy === 'preview'} disabled={accounts.length === 0}>
              {preview ? '重新预检' : '1. 执行预检 Preview'}
            </Button>
            {preview && (
              <Button
                type="button"
                variant={side === 'BUY' ? 'market-buy' : 'market-sell'}
                className="flex-1"
                loading={busy === 'submit'}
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
};
