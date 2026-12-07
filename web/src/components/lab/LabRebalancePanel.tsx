import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Scale, Sparkles } from 'lucide-react';
import { api, ApiError } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import { useSymbolPrefetch } from '../../hooks/useSymbolPrefetch';
import type { AggregatedPosition, RebalancePlan } from '../../types/api';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import { directionColor, fmtMoney, fmtPrice, fmtQty, maskMoneyInText } from '../../utils/format';
import { matchesPositionFuzzy } from '../../utils/fuzzySearch';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  EmptyState,
  SearchInput,
  StatTile,
  Switch,
} from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';
import { assetWeightPct, buildAssetWeightDrafts, formatWeightDraft, parseStrictNumber } from './labUtils';

export interface LabRebalancePanelProps {
  positions: AggregatedPosition[];
  totalAssets: number;
  currentCashPct: number;
  accountScope: string;
  canTrade: boolean;
  onOpenTrade: (draft?: TradeDraft) => void;
  getPrefetchHandlers: ReturnType<typeof useSymbolPrefetch>['getPrefetchHandlers'];
}

export const LabRebalancePanel: React.FC<LabRebalancePanelProps> = ({
  positions,
  totalAssets,
  currentCashPct,
  accountScope,
  canTrade,
  onOpenTrade,
  getPrefetchHandlers,
}) => {
  const { privacy, toast } = usePreferences();

  // --- Tab 2: Multi-Broker Rebalancer (total-assets unified basis + strict validation) ---
  const [targetWeightTexts, setTargetWeightTexts] = useState<Record<string, string>>({});
  const [extraCashText, setExtraCashText] = useState('0');
  const [driftThresholdText, setDriftThresholdText] = useState('1.0');
  const [rebalSearch, setRebalSearch] = useState('');
  const [preferIbkr, setPreferIbkr] = useState(true);
  const [rebalPlan, setRebalPlan] = useState<RebalancePlan | null>(null);
  const [rebalBusy, setRebalBusy] = useState(false);
  const prevAccountScopeRef = useRef(accountScope);

  useEffect(() => {
    const scopeChanged = prevAccountScopeRef.current !== accountScope;
    if (scopeChanged) {
      prevAccountScopeRef.current = accountScope;
      setRebalPlan(null);
      setTargetWeightTexts(buildAssetWeightDrafts(positions, totalAssets));
      return;
    }
    if (positions.length === 0) return;
    setTargetWeightTexts((prev) => {
      if (Object.keys(prev).length === 0) {
        return buildAssetWeightDrafts(positions, totalAssets);
      }
      let missing = false;
      for (const p of positions) {
        if (!(p.symbol in prev)) {
          missing = true;
          break;
        }
      }
      if (!missing) return prev;
      const next = { ...prev };
      for (const p of positions) {
        if (!(p.symbol in next)) {
          next[p.symbol] = '0';
        }
      }
      return next;
    });
  }, [positions, totalAssets, accountScope]);

  const extraCashNum = parseStrictNumber(extraCashText);
  const driftThresholdNum = parseStrictNumber(driftThresholdText);
  const extraCashErr = extraCashNum === null || extraCashNum < 0 ? '追加现金须为 ≥ 0 的数字' : '';
  const driftThresholdErr =
    driftThresholdNum === null || driftThresholdNum < 0.1 || driftThresholdNum > 50
      ? '偏离阈值须在 0.1%–50% 之间'
      : '';

  const weightValidation = useMemo(() => {
    let sum = 0;
    const badSymbols: string[] = [];
    for (const p of positions) {
      const raw = targetWeightTexts[p.symbol] ?? '';
      const n = parseStrictNumber(raw);
      if (n === null || n < 0 || n > 100) {
        badSymbols.push(p.symbol);
      } else {
        sum += n;
      }
    }
    const roundedSum = Math.round(sum * 10) / 10;
    return { sum: roundedSum, badSymbols };
  }, [positions, targetWeightTexts]);

  const targetSum = weightValidation.sum;
  const rebalFormInvalid =
    Boolean(extraCashErr) ||
    Boolean(driftThresholdErr) ||
    weightValidation.badSymbols.length > 0 ||
    targetSum > 100;

  const filteredRebalPositions = useMemo(() => {
    if (!rebalSearch.trim()) return positions;
    return positions.filter((p) => matchesPositionFuzzy(p, rebalSearch));
  }, [positions, rebalSearch]);

  const runRebalance = async () => {
    if (rebalFormInvalid || extraCashNum === null || driftThresholdNum === null) {
      toast('请先修正左侧标红的权重或参数输入', 'warning');
      return;
    }
    setRebalBusy(true);
    try {
      const targets = positions.map((p) => ({
        symbol: p.symbol,
        target_weight: parseStrictNumber(targetWeightTexts[p.symbol] ?? '') ?? 0,
      }));
      const plan = await api.labRebalance({
        targets,
        extra_cash: extraCashNum,
        drift_threshold: driftThresholdNum,
        prefer_ibkr_fractional: preferIbkr,
        account: accountScope !== 'ALL' ? accountScope : undefined,
      });
      setRebalPlan(plan);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '计算再平衡方案失败', 'danger');
    } finally {
      setRebalBusy(false);
    }
  };

  return (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-5 lg:sticky lg:top-[calc(var(--topbar-h)+52px)]">
            <Card
              icon={<Scale className="h-4 w-4" />}
              title="目标权重与新入金设定（占总资产口径）"
              subtitle="权重统一按含现金总资产计算，自动区分 Schwab 整股与 IBKR 碎股能力"
              action={
                <Badge tone={targetSum > 100 ? 'danger' : 'accent'}>
                  目标股票 {targetSum.toFixed(1)}% · 目标现金 {Math.max(0, Math.round((100 - targetSum) * 10) / 10).toFixed(1)}%
                </Badge>
              }
            >
              <div className="space-y-4 text-xs">
                {/* Multi-color stacked live target allocation bar */}
                <div className="space-y-2">
                  {(() => {
                    const barColors = [
                      'var(--chart-1)',
                      'var(--chart-2)',
                      'var(--chart-3)',
                      'var(--chart-4)',
                      'var(--chart-5)',
                      'var(--chart-6)',
                      'var(--chart-7)',
                    ];
                    const weightedSlices = positions
                      .map((p, idx) => ({
                        symbol: p.symbol,
                        w: Math.max(0, parseStrictNumber(targetWeightTexts[p.symbol] ?? '') ?? 0),
                        color: barColors[idx % barColors.length],
                      }))
                      .filter((s) => s.w > 0);
                    const cashSlice = Math.max(0, 100 - targetSum);
                    const denom = Math.max(100, targetSum);
                    return (
                      <div className="space-y-1.5">
                        <div
                          data-testid="rebalance-allocation-bar"
                          className="h-2.5 w-full rounded-full overflow-hidden flex gap-[1.5px]"
                          style={{
                            backgroundColor: 'var(--surface-inset)',
                            boxShadow: targetSum > 100 ? '0 0 0 1.5px var(--status-danger)' : undefined,
                          }}
                        >
                          {weightedSlices.map((s) => (
                            <div
                              key={s.symbol}
                              title={`${s.symbol} 目标 ${s.w.toFixed(1)}%`}
                              className="h-full transition-[width] duration-200 first:rounded-l-full last:rounded-r-full"
                              style={{ width: `${(s.w / denom) * 100}%`, backgroundColor: s.color }}
                            />
                          ))}
                          {cashSlice > 0 && (
                            <div
                              title={`目标现金 ${cashSlice.toFixed(1)}%`}
                              className="h-full flex-1 transition-[width] duration-200"
                              style={{ backgroundColor: 'var(--surface-hover)' }}
                            />
                          )}
                        </div>
                        <div className="flex items-center justify-between text-[11px] num" style={{ color: 'var(--text-muted)' }}>
                          <span>已分配股票 {targetSum.toFixed(1)}%</span>
                          <span>现金预留 {cashSlice.toFixed(1)}%</span>
                        </div>
                      </div>
                    );
                  })()}
                  {targetSum > 100 && (
                    <div role="alert" className="text-[11.5px] font-medium" style={{ color: 'var(--status-danger)' }}>
                      目标权重合计 {targetSum.toFixed(1)}% 超过 100%，请调低部分标的后再生成计划。
                    </div>
                  )}
                  {targetSum > 95 && targetSum <= 100 && currentCashPct > 5 && (
                    <AlertBanner tone="warning">
                      当前目标现金仅 {(100 - targetSum).toFixed(1)}%（低于现有现金仓位 {currentCashPct.toFixed(1)}%），将动用现金安全垫补仓。
                    </AlertBanner>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      模拟追加现金 (USD)
                    </span>
                    <input
                      type="number"
                      min={0}
                      step={500}
                      aria-invalid={Boolean(extraCashErr)}
                      value={extraCashText}
                      onChange={(e) => setExtraCashText(e.target.value)}
                      className="field num font-semibold"
                      style={extraCashErr ? { borderColor: 'var(--status-danger)' } : undefined}
                    />
                    {extraCashErr && (
                      <span role="alert" className="block text-[11px]" style={{ color: 'var(--status-danger)' }}>
                        {extraCashErr}
                      </span>
                    )}
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      偏离触发阈值 (%)
                    </span>
                    <input
                      type="number"
                      min={0.1}
                      max={50}
                      step={0.5}
                      aria-invalid={Boolean(driftThresholdErr)}
                      value={driftThresholdText}
                      onChange={(e) => setDriftThresholdText(e.target.value)}
                      className="field num font-semibold"
                      style={driftThresholdErr ? { borderColor: 'var(--status-danger)' } : undefined}
                    />
                    {driftThresholdErr && (
                      <span role="alert" className="block text-[11px]" style={{ color: 'var(--status-danger)' }}>
                        {driftThresholdErr}
                      </span>
                    )}
                  </label>
                </div>

                <div
                  className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-3"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <span className="text-[12.5px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
                    优先将买入路由至 IBKR 账户（启用按金额/碎股精准对齐）
                  </span>
                  <Switch
                    checked={preferIbkr}
                    onChange={setPreferIbkr}
                    label="优先将买入路由至 IBKR 账户（启用按金额/碎股精准对齐）"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <Button
                    variant="primary"
                    size="md"
                    loading={rebalBusy}
                    disabled={rebalFormInvalid}
                    onClick={() => void runRebalance()}
                  >
                    <Scale className="h-4 w-4" /> 生成多券商调仓计划
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setTargetWeightTexts(buildAssetWeightDrafts(positions, totalAssets))}
                  >
                    按当前总资产重置
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (positions.length === 0) return;
                      const eq = Math.round((90 / positions.length) * 10) / 10;
                      const next: Record<string, string> = {};
                      positions.forEach((p) => (next[p.symbol] = formatWeightDraft(eq)));
                      setTargetWeightTexts(next);
                    }}
                  >
                    等权重置 (90%)
                  </Button>
                </div>

                {positions.length > 5 && (
                  <SearchInput
                    value={rebalSearch}
                    onChange={setRebalSearch}
                    placeholder={`筛选 ${positions.length} 只持仓标的…`}
                    ariaLabel="筛选再平衡持仓标的"
                    size="sm"
                  />
                )}

                <div className="max-h-[380px] overflow-y-auto divide-y pr-1" style={{ borderColor: 'var(--border)' }}>
                  {filteredRebalPositions.map((p, idx) => {
                    const curAssetW = assetWeightPct(p, totalAssets);
                    const rawTgt = targetWeightTexts[p.symbol] ?? '';
                    const parsedTgt = parseStrictNumber(rawTgt) ?? 0;
                    const deltaW = parsedTgt - curAssetW;
                    const isBad = weightValidation.badSymbols.includes(p.symbol);
                    const barColors = [
                      'var(--chart-1)',
                      'var(--chart-2)',
                      'var(--chart-3)',
                      'var(--chart-4)',
                      'var(--chart-5)',
                      'var(--chart-6)',
                      'var(--chart-7)',
                    ];
                    const dotColor = barColors[idx % barColors.length];
                    const sliderMax = Math.max(50, Math.min(100, Math.ceil(Math.max(curAssetW, parsedTgt) / 10) * 10 + 10));
                    return (
                      <div
                        key={p.symbol}
                        className="py-3 first:pt-1 space-y-2"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: dotColor }}
                            />
                            <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <Link
                                  to={`/research/${encodeURIComponent(p.symbol)}`}
                                  className="num text-[14px] font-bold tracking-tight hover:underline"
                                >
                                  {p.symbol}
                                </Link>
                                <span className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                                  {fmtPrice(p.last_price)}
                                </span>
                                {!isBad && Math.abs(deltaW) >= 0.2 && (
                                  <span
                                    className="num text-[11px] font-semibold"
                                    style={{ color: directionColor(deltaW) }}
                                  >
                                    {deltaW > 0 ? `+${deltaW.toFixed(1)}%` : `${deltaW.toFixed(1)}%`}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] num mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                                当前占总资产 {curAssetW.toFixed(1)}%
                                {currentCashPct >= 0.5 && p.weight != null && (
                                  <span> · 持仓内 {p.weight.toFixed(1)}%</span>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step={0.1}
                              aria-label={`${p.symbol} 目标权重`}
                              aria-invalid={isBad}
                              value={rawTgt}
                              onChange={(e) =>
                                setTargetWeightTexts((prev) => ({
                                  ...prev,
                                  [p.symbol]: e.target.value,
                                }))
                              }
                              className="num h-8.5 w-19 rounded-[8px] px-2 text-right text-[13px] font-semibold outline-none"
                              style={{
                                backgroundColor: 'var(--surface-inset)',
                                boxShadow: isBad
                                  ? 'inset 0 0 0 1px var(--status-danger)'
                                  : 'inset 0 0 0 1px var(--border)',
                              }}
                            />
                            <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                              %
                            </span>
                          </div>
                        </div>

                        {/* Interactive Slider synchronized with numeric input */}
                        <div className="flex items-center gap-2.5 pl-5">
                          <input
                            type="range"
                            min={0}
                            max={sliderMax}
                            step={0.5}
                            aria-label={`${p.symbol} 目标权重滑块`}
                            value={Math.max(0, Math.min(sliderMax, parsedTgt))}
                            onChange={(e) =>
                              setTargetWeightTexts((prev) => ({
                                ...prev,
                                [p.symbol]: formatWeightDraft(Number(e.target.value)),
                              }))
                            }
                            className="meridian-slider flex-1"
                          />
                          <span className="num text-[10.5px] w-9 text-right shrink-0" style={{ color: 'var(--text-muted)' }}>
                            /{sliderMax}%
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </Card>
          </div>

          <div className="lg:col-span-7">
            <Card
              icon={<Sparkles className="h-4 w-4" />}
              title="可执行多券商调仓指令单"
              subtitle={
                canTrade
                  ? '遵循 Schwab 整股与 IBKR 碎股规则，卖出优先按 HIFO 跨账户分拆，点击「送入委托单」直达预检'
                  : '遵循 Schwab 整股与 IBKR 碎股规则与 HIFO 跨账户路由（访客演示模式为只读，登录后可一键预检下单）'
              }
            >
              {!rebalPlan ? (
                <EmptyState
                  icon={<Scale className="h-6 w-6" />}
                  title="尚未生成调仓计划"
                  description="在左侧调整各标的目标权重（占总资产口径）或输入模拟新入金，点击「生成多券商调仓计划」。"
                />
              ) : (
                <div className="space-y-4">
                  <div
                    className="grid grid-cols-1 sm:grid-cols-3 pb-4"
                    style={{ borderBottom: '1px solid var(--border)' }}
                  >
                    <div className="sm:pr-4 py-1">
                      <StatTile
                        label={rebalPlan.extra_cash > 0 ? '调仓后总资产（含新入金）' : '调仓基准总资产'}
                        value={fmtMoney(rebalPlan.projected_total, privacy)}
                        size="lg"
                      />
                    </div>
                    <div
                      className="sm:px-4 py-1 border-t sm:border-t-0 sm:border-l mt-2 sm:mt-0 pt-2 sm:pt-1"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <StatTile
                        label="拟买入 / 拟卖出"
                        value={`${fmtMoney(rebalPlan.total_buy_value, privacy)} / ${fmtMoney(rebalPlan.total_sell_value, privacy)}`}
                        size="md"
                      />
                    </div>
                    <div
                      className="sm:pl-4 py-1 border-t sm:border-t-0 sm:border-l mt-2 sm:mt-0 pt-2 sm:pt-1"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <StatTile
                        label="预计剩余现金"
                        value={fmtMoney(rebalPlan.est_residual_cash, privacy)}
                        size="lg"
                      />
                    </div>
                  </div>

                  {/* Mobile rebalance action cards */}
                  <div className="md:hidden space-y-2.5">
                    {rebalPlan.actions.map((a, idx) => (
                      <div
                        key={`${a.symbol}-${a.account_id}-${a.action}-${idx}`}
                        className="rounded-2xl p-3.5 space-y-2.5"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <TickerBadge symbol={a.symbol} size="sm" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <Link
                                  to={`/research/${encodeURIComponent(a.symbol)}`}
                                  {...getPrefetchHandlers(a.symbol)}
                                  className="num text-[15px] font-bold tracking-tight hover:underline"
                                >
                                  {a.symbol}
                                </Link>
                                <Badge tone={a.action === 'BUY' ? 'up' : a.action === 'SELL' ? 'down' : 'neutral'}>
                                  {a.action}
                                </Badge>
                              </div>
                              <div className="text-[12px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                                {a.account_label}
                                {a.note ? ` · ${maskMoneyInText(a.note, privacy)}` : ''}
                              </div>
                            </div>
                          </div>
                          {a.action !== 'HOLD' && (
                            <div className="text-right num shrink-0">
                              <div className="text-[14px] font-semibold">{fmtQty(a.suggested_shares, privacy)} 股</div>
                              <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                                {fmtMoney(a.suggested_cash, privacy)}
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="num text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                            占总资产 {a.current_weight.toFixed(1)}% → {a.target_weight.toFixed(1)}% →{' '}
                            <strong style={{ color: 'var(--text)' }}>{a.after_weight.toFixed(1)}%</strong>
                          </span>
                          {a.action !== 'HOLD' && (
                            <Button
                              size="sm"
                              variant="soft"
                              disabled={!canTrade}
                              title={!canTrade ? '访客演示模式为只读沙盒，登录主账号后可送入委托预检' : undefined}
                              onClick={() =>
                                onOpenTrade({
                                  symbol: a.symbol,
                                  side: a.action === 'BUY' ? 'BUY' : 'SELL',
                                  order_mode: !a.whole_share_only && a.suggested_cash > 0 ? 'DOLLARS' : 'SHARES',
                                  cash_amount: !a.whole_share_only && a.suggested_cash > 0 ? a.suggested_cash : undefined,
                                  quantity: a.suggested_shares,
                                  account_hash: a.account_id,
                                })
                              }
                            >
                              送入委托单
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Desktop table with sticky header */}
                  <div className="hidden md:block max-h-[600px] overflow-auto">
                    <table className="w-full dense-table text-left">
                      <thead className="sticky top-0 z-[1]">
                        <tr>
                          <th>标的 / 路由</th>
                          <th className="whitespace-nowrap">动作</th>
                          <th className="text-right whitespace-nowrap" title="均按含现金总资产口径计算">
                            当前 → 目标 → 调后
                          </th>
                          <th className="text-right whitespace-nowrap">建议股数 / 金额</th>
                          <th className="text-right whitespace-nowrap">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rebalPlan.actions.map((a, idx) => (
                          <tr key={`${a.symbol}-${a.account_id}-${a.action}-${idx}`}>
                            <td className="max-w-[230px]">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <TickerBadge symbol={a.symbol} size="sm" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <Link
                                      to={`/research/${encodeURIComponent(a.symbol)}`}
                                      {...getPrefetchHandlers(a.symbol)}
                                      className="num text-[14px] font-bold tracking-tight hover:underline"
                                    >
                                      {a.symbol}
                                    </Link>
                                    <Badge tone="neutral">{a.whole_share_only ? '整股' : '碎股'}</Badge>
                                  </div>
                                  <div
                                    className="text-[11.5px] mt-0.5 truncate"
                                    style={{ color: 'var(--text-muted)' }}
                                    title={`${a.account_label}${a.note ? ` · ${maskMoneyInText(a.note, privacy)}` : ''}`}
                                  >
                                    {a.account_label}
                                    {a.note ? ` · ${maskMoneyInText(a.note, privacy)}` : ''}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="whitespace-nowrap">
                              <Badge tone={a.action === 'BUY' ? 'up' : a.action === 'SELL' ? 'down' : 'neutral'}>
                                {a.action}
                              </Badge>
                            </td>
                            <td className="text-right num text-[12.5px] whitespace-nowrap">
                              {a.current_weight.toFixed(1)}% → {a.target_weight.toFixed(1)}% →{' '}
                              <strong>{a.after_weight.toFixed(1)}%</strong>
                            </td>
                            <td className="text-right num whitespace-nowrap">
                              {a.action === 'HOLD' ? (
                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                              ) : (
                                <>
                                  <div className="font-semibold">{fmtQty(a.suggested_shares, privacy)} 股</div>
                                  <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                                    {fmtMoney(a.suggested_cash, privacy)}
                                  </div>
                                </>
                              )}
                            </td>
                            <td className="text-right whitespace-nowrap">
                              {a.action !== 'HOLD' && (
                                <Button
                                  size="sm"
                                  variant="soft"
                                  disabled={!canTrade}
                                  title={!canTrade ? '访客演示模式为只读沙盒，登录主账号后可送入委托预检' : undefined}
                                  onClick={() =>
                                    onOpenTrade({
                                      symbol: a.symbol,
                                      side: a.action === 'BUY' ? 'BUY' : 'SELL',
                                      order_mode: !a.whole_share_only && a.suggested_cash > 0 ? 'DOLLARS' : 'SHARES',
                                      cash_amount: !a.whole_share_only && a.suggested_cash > 0 ? a.suggested_cash : undefined,
                                      quantity: a.suggested_shares,
                                      account_hash: a.account_id,
                                    })
                                  }
                                >
                                  送入委托单
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </Card>
          </div>
        </div>
  );
};
