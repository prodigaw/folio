import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Calculator, Copy, Globe, RefreshCw } from 'lucide-react';
import { api, ApiError } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import { useBriefingQuery } from '../../hooks/useAppQueries';
import type { AggregatedPosition, OptionOverlayResult } from '../../types/api';
import {
  directionColor,
  fmtInt,
  fmtMoney,
  fmtPrice,
  fmtQty,
  fmtSignedDollar,
  maskMoneyInText,
} from '../../utils/format';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  QueryErrorPanel,
  SegmentedControl,
  Skeleton,
} from '../ui/Primitives';
import { defaultIvForSymbol, parseStrictNumber, redactMcpDollarFields } from './labUtils';

export const LabCopilotPanel: React.FC<{
  positions: AggregatedPosition[];
  accountScope: string;
  enabled: boolean;
}> = ({ positions, accountScope, enabled }) => {
  const { privacy, toast } = usePreferences();
  const seededInitialSymRef = useRef<string>(positions[0]?.symbol || '');

  // --- Tab 5: Intelligent Briefing, Option Overlay (Scheme B) & FX ---
  const {
    data: briefing,
    isLoading: briefingLoading,
    isError: briefingError,
    error: briefingErrObj,
    refetch: refetchBriefing,
  } = useBriefingQuery(accountScope, enabled);
  const [optSym, setOptSym] = useState(positions[0]?.symbol || 'NVDA');
  const [optStrategy, setOptStrategy] = useState<'COVERED_CALL' | 'CASH_SECURED_PUT'>('COVERED_CALL');
  const [optSpot, setOptSpot] = useState(String(positions[0]?.last_price ?? 140));
  const [optStrike, setOptStrike] = useState(String(Math.round((positions[0]?.last_price ?? 140) * 1.07)));
  const [optDte, setOptDte] = useState('30');
  const [optIv, setOptIv] = useState(() =>
    defaultIvForSymbol(positions[0]?.symbol || 'NVDA', positions[0]?.asset_type)
  );
  const [optContracts, setOptContracts] = useState('1');
  const [optCostBasis, setOptCostBasis] = useState(
    positions[0]?.avg_cost ? positions[0].avg_cost.toFixed(2) : ''
  );
  const [optFormError, setOptFormError] = useState('');
  const [optCalcBusy, setOptCalcBusy] = useState(false);
  const [optResult, setOptResult] = useState<OptionOverlayResult | null>(null);

  useEffect(() => {
    if (positions.length === 0 || seededInitialSymRef.current) return;
    const first = positions[0];
    seededInitialSymRef.current = first.symbol;
    setOptSym(first.symbol);
    setOptIv(defaultIvForSymbol(first.symbol, first.asset_type));
    if (first.last_price) {
      setOptSpot(first.last_price.toFixed(2));
      setOptStrike(String(Math.round(first.last_price * 1.07)));
    }
    if (first.avg_cost > 0) {
      setOptCostBasis(first.avg_cost.toFixed(2));
    }
  }, [positions]);

  const optHeldPosition = useMemo(
    () => positions.find((p) => p.symbol.toUpperCase() === optSym.trim().toUpperCase()),
    [positions, optSym]
  );
  const optContractsNum = parseStrictNumber(optContracts) ?? 1;
  const optCoverageShortfall =
    optStrategy === 'COVERED_CALL' &&
    optContractsNum >= 1 &&
    (optHeldPosition?.quantity ?? 0) < optContractsNum * 100;

  const handleOptSymChange = (val: string) => {
    const up = val.toUpperCase();
    setOptSym(up);
    const held = positions.find((p) => p.symbol.toUpperCase() === up.trim());
    setOptIv(defaultIvForSymbol(up, held?.asset_type));
    if (held) {
      if (held.last_price) {
        setOptSpot(held.last_price.toFixed(2));
        setOptStrike((held.last_price * 1.07).toFixed(2));
      }
      if (held.avg_cost > 0) {
        setOptCostBasis(held.avg_cost.toFixed(2));
      }
    }
  };

  const runOptionCalc = async () => {
    if (optCalcBusy) return;
    const spot = parseStrictNumber(optSpot);
    const strike = parseStrictNumber(optStrike);
    const dte = parseStrictNumber(optDte);
    const iv = parseStrictNumber(optIv);
    const contracts = parseStrictNumber(optContracts);
    const costBasis = optCostBasis.trim() === '' ? 0 : parseStrictNumber(optCostBasis);

    if (spot === null || spot <= 0) {
      setOptFormError('现价不能为空且必须大于 0');
      return;
    }
    if (strike === null || strike <= 0) {
      setOptFormError('行权价不能为空且必须大于 0');
      return;
    }
    if (dte === null || !Number.isInteger(dte) || dte < 1 || dte > 1825) {
      setOptFormError('到期天数须为 1–1825 之间的整数');
      return;
    }
    if (iv === null || iv < 1 || iv > 500) {
      setOptFormError('隐含波动率 IV 须在 1%–500% 之间');
      return;
    }
    if (contracts === null || !Number.isInteger(contracts) || contracts < 1 || contracts > 10000) {
      setOptFormError('合约张数须为 1–10000 之间的整数');
      return;
    }
    if (costBasis === null || costBasis < 0) {
      setOptFormError('持仓成本价须为空或 ≥ 0 的数字');
      return;
    }
    setOptFormError('');
    setOptCalcBusy(true);
    try {
      const res = await api.labOptionOverlay({
        symbol: optSym.trim().toUpperCase() || 'US',
        strategy: optStrategy,
        spot_price: spot,
        strike,
        dte_days: dte,
        iv_pct: iv,
        contracts,
        cost_basis: costBasis > 0 ? costBasis : undefined,
      });
      setOptResult(res);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '期权测算失败';
      setOptFormError(msg);
      toast(msg, 'danger');
    } finally {
      setOptCalcBusy(false);
    }
  };

  const copyMcpContext = async () => {
    if (!briefing?.mcp_context) return;
    try {
      const payload = privacy ? redactMcpDollarFields(briefing.mcp_context) : briefing.mcp_context;
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      toast(
        privacy ? '已复制脱敏版 MCP 组合上下文 JSON（隐私模式已隐藏绝对金额）' : '已复制结构化 MCP 组合上下文 JSON',
        'success'
      );
    } catch {
      toast('浏览器剪贴板权限受限，请手动复制', 'warning');
    }
  };

  return (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 space-y-4">
              <Card
                icon={<Bot className="h-4 w-4" />}
                title={
                  briefing?.headline
                    ? privacy
                      ? maskMoneyInText(briefing.headline)
                      : briefing.headline
                    : '智能组合诊断与风控简报'
                }
                subtitle={
                  briefing?.ai_narrative
                    ? `AI 增强引擎：${briefing.ai_provider} · 支持一键复制 MCP 上下文 JSON`
                    : `规则引擎确定性诊断 (${briefing?.ai_provider || 'deterministic-engine'}) · 支持一键复制 MCP 上下文 JSON`
                }
                action={
                  <div className="flex items-center gap-1.5">
                    {privacy && <Badge tone="warning">隐私遮罩</Badge>}
                    <Button size="sm" variant="soft" disabled={!briefing?.mcp_context} onClick={() => void copyMcpContext()}>
                      <Copy className="h-3.5 w-3.5" /> 复制 MCP JSON
                    </Button>
                    <IconButton size="sm" label="刷新诊断简报" onClick={() => void refetchBriefing()}>
                      <RefreshCw className="h-4 w-4" />
                    </IconButton>
                  </div>
                }
              >
                {briefingLoading ? (
                  <div className="space-y-3">
                    <Skeleton className="h-24" />
                    <Skeleton className="h-32" />
                    <div className="text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                      正在生成组合诊断简报…
                    </div>
                  </div>
                ) : briefingError || !briefing ? (
                  <QueryErrorPanel
                    title="无法生成组合诊断简报"
                    message={briefingErrObj instanceof Error ? briefingErrObj.message : '接口请求异常，请重试'}
                    onRetry={() => void refetchBriefing()}
                  />
                ) : (
                  <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                    {briefing.ai_narrative && (
                      <div className="pb-4 text-[13.5px] leading-relaxed" style={{ borderColor: 'var(--border)' }}>
                        {privacy ? maskMoneyInText(briefing.ai_narrative) : briefing.ai_narrative}
                      </div>
                    )}
                    {briefing.sections.map((sec) => (
                      <div
                        key={sec.title}
                        className="py-3.5 first:pt-1 last:pb-1 space-y-2"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        <div className="flex items-center gap-2">
                          <Badge
                            dot
                            tone={
                              sec.severity === 'danger'
                                ? 'danger'
                                : sec.severity === 'warning'
                                ? 'warning'
                                : sec.severity === 'success'
                                ? 'success'
                                : 'info'
                            }
                          >
                            {sec.title}
                          </Badge>
                        </div>
                        <ul className="list-disc pl-4 space-y-1.5 text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                          {sec.bullets.map((b, idx) => (
                            <li key={idx}>{privacy ? maskMoneyInText(b) : b}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>

            <div className="lg:col-span-5 space-y-4">
              <Card
                icon={<Calculator className="h-4 w-4" />}
                title="Covered Call / CSP 收益增强测算器 (Black-Scholes)"
                subtitle="纯数学测算权利金年化收益率、Delta/Theta、担保金与下行保护位（不涉及实盘期权交易）"
              >
                <div className="space-y-3.5 text-xs">
                  <SegmentedControl<'COVERED_CALL' | 'CASH_SECURED_PUT'>
                    size="sm"
                    block
                    value={optStrategy}
                    onChange={setOptStrategy}
                    options={[
                      { value: 'COVERED_CALL', label: '备兑看涨 (Covered Call)' },
                      { value: 'CASH_SECURED_PUT', label: '现金担保卖沽 (CSP)' },
                    ]}
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        标的
                      </span>
                      <input
                        value={optSym}
                        onChange={(e) => handleOptSymChange(e.target.value)}
                        className="field mono uppercase font-semibold"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        现价 ($)
                      </span>
                      <input
                        type="number"
                        step="any"
                        value={optSpot}
                        onChange={(e) => {
                          setOptSpot(e.target.value);
                          setOptFormError('');
                        }}
                        className="field num font-semibold"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        行权价 ($)
                      </span>
                      <input
                        type="number"
                        step="any"
                        value={optStrike}
                        onChange={(e) => {
                          setOptStrike(e.target.value);
                          setOptFormError('');
                        }}
                        className="field num font-semibold"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        到期天数
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={1825}
                        value={optDte}
                        onChange={(e) => {
                          setOptDte(e.target.value);
                          setOptFormError('');
                        }}
                        className="field num font-semibold"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        IV (%)
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        step="any"
                        value={optIv}
                        onChange={(e) => {
                          setOptIv(e.target.value);
                          setOptFormError('');
                        }}
                        className="field num font-semibold"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        合约张数 (×100股)
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        value={optContracts}
                        onChange={(e) => {
                          setOptContracts(e.target.value);
                          setOptFormError('');
                        }}
                        className="field num font-semibold"
                      />
                    </label>
                  </div>
                  {optStrategy === 'COVERED_CALL' && (
                    <label className="block space-y-1">
                      <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        持仓均价成本 ($/股，可选，用于计算真实保本价)
                      </span>
                      <input
                        type={privacy ? 'password' : 'number'}
                        min={0}
                        step="any"
                        placeholder="留空则按现价计算下行保护位"
                        value={optCostBasis}
                        onChange={(e) => {
                          setOptCostBasis(e.target.value);
                          setOptFormError('');
                        }}
                        className="field num font-semibold"
                      />
                    </label>
                  )}
                  {optCoverageShortfall && (
                    <AlertBanner tone="warning">
                      当前持仓仅 {fmtQty(optHeldPosition?.quantity ?? 0, privacy)} 股（需 {optContractsNum * 100} 股覆盖{' '}
                      {optContractsNum} 张 Covered Call），存在{' '}
                      {fmtQty(Math.max(0, optContractsNum * 100 - (optHeldPosition?.quantity ?? 0)), privacy)} 股未覆盖缺口。
                    </AlertBanner>
                  )}
                  {optFormError && (
                    <AlertBanner tone="danger">
                      {optFormError}
                    </AlertBanner>
                  )}
                  <Button
                    size="md"
                    variant="primary"
                    block
                    loading={optCalcBusy}
                    disabled={optCalcBusy}
                    onClick={() => void runOptionCalc()}
                  >
                    <Calculator className="h-4 w-4" /> 计算权利金与希腊字母
                  </Button>

                  {optResult && (
                    <div
                      className="grid grid-cols-2 rounded-[var(--radius-card)] overflow-hidden mt-1"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <div className="p-3.5">
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          总权利金 ({optResult.contracts} 张) / 年化
                        </div>
                        <div className="num text-[15.5px] font-bold mt-1" style={{ color: 'var(--accent)' }}>
                          {fmtMoney(optResult.total_premium, privacy)} · {optResult.annualized_yield_pct.toFixed(1)}%
                        </div>
                        <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          每股 {fmtPrice(optResult.option_price)} · 周期 {optResult.period_return_pct.toFixed(2)}%
                        </div>
                      </div>
                      <div className="p-3.5 border-l">
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          Delta (每股) / 指派概率
                        </div>
                        <div className="num text-[15.5px] font-bold mt-1">
                          Δ {optResult.delta.toFixed(2)} · {optResult.assignment_prob_pct.toFixed(1)}%
                        </div>
                        <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          Gamma {optResult.gamma.toFixed(4)} /股
                        </div>
                      </div>
                      <div className="p-3.5 border-t">
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          {optResult.strategy === 'COVERED_CALL' ? '按现价下行保护位' : '行权净持仓成本'}
                        </div>
                        <div className="num text-[15.5px] font-bold mt-1">{fmtPrice(optResult.breakeven_price)}</div>
                        <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {optResult.strategy === 'COVERED_CALL'
                            ? optResult.cost_basis_breakeven != null
                              ? `按成本价真实保本: ${privacy ? '••••' : fmtPrice(optResult.cost_basis_breakeven)}`
                              : '现价 − 每股权利金'
                            : '行权价 − 每股权利金'}
                        </div>
                      </div>
                      <div className="p-3.5 border-t border-l">
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          卖方时间收益 Theta (日)
                        </div>
                        <div
                          className="num text-[15.5px] font-bold mt-1"
                          style={{ color: directionColor(optResult.theta_per_day) }}
                        >
                          {fmtSignedDollar(optResult.theta_per_day, 3)}/股
                        </div>
                        <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          合计{' '}
                          {fmtSignedDollar(
                            optResult.theta_total_per_day ?? optResult.theta_per_day * 100 * optResult.contracts,
                            2,
                            privacy
                          )}
                          /日
                        </div>
                      </div>
                      <div className="p-3.5 border-t">
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          期权增量最大收益 ({optResult.contracts} 张)
                        </div>
                        <div className="num text-[15.5px] font-bold mt-1">
                          {fmtMoney(
                            optResult.incremental_max_profit ?? optResult.max_profit ?? optResult.total_premium,
                            privacy
                          )}
                        </div>
                        <div className="num text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--text-muted)' }}>
                          {optResult.strategy === 'COVERED_CALL' && optResult.upside_cap_price ? (
                            <>
                              上行封顶价 {fmtPrice(optResult.upside_cap_price)}
                              {optResult.cost_basis_breakeven != null &&
                                optResult.max_profit != null &&
                                optResult.incremental_max_profit != null &&
                                Math.abs(optResult.max_profit - optResult.incremental_max_profit) > 0.01 && (
                                  <span> · 含浮盈总收益 {fmtMoney(optResult.max_profit, privacy)}</span>
                                )}
                            </>
                          ) : (
                            '到期未行权全额留存权利金'
                          )}
                        </div>
                      </div>
                      <div className="p-3.5 border-t border-l">
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          {optResult.strategy === 'COVERED_CALL' ? '对应现货名义市值' : '所需担保现金占用'}
                        </div>
                        <div className="num text-[15.5px] font-bold mt-1">
                          {fmtMoney(optResult.collateral_required, privacy)}
                        </div>
                        <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          对应 {optResult.contracts * 100} 股标的
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </Card>
            </div>
          </div>

          <Card
            icon={<Globe className="h-4 w-4" />}
            title="跨境多币种净值折算与 ±5% 汇率冲击"
            subtitle="面向跨境美元资产投资者的多币种购买力对照（按参考静态汇率折算）"
          >
            {briefingLoading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3" aria-busy="true">
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
                <Skeleton className="h-20 hidden sm:block" />
                <Skeleton className="h-20 hidden lg:block" />
              </div>
            ) : briefingError || !briefing ? (
              <QueryErrorPanel
                title="无法加载多币种净值折算"
                message={briefingErrObj instanceof Error ? briefingErrObj.message : '接口请求异常，请重试'}
                onRetry={() => void refetchBriefing()}
                compact
              />
            ) : (briefing.fx_exposure ?? []).length === 0 ? (
              <EmptyState compact title="暂无多币种汇率折算数据" />
            ) : (
              <div
                className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 rounded-[var(--radius-card)] overflow-hidden"
                style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                {(briefing.fx_exposure ?? []).map((fx, idx, arr) => {
                  const isLastOdd2 = arr.length % 2 === 1 && idx === arr.length - 1;
                  const isLastRem3 = arr.length === 5 && idx === 4;
                  return (
                    <div
                      key={fx.code}
                      className={`p-3.5 space-y-1.5 min-w-0 ${
                        idx >= 3
                          ? 'border-t lg:border-t-0'
                          : idx === 2
                          ? 'border-t sm:border-t-0'
                          : ''
                      } ${idx % 2 === 1 ? 'border-l' : ''} ${
                        idx % 3 === 0 ? 'sm:border-l-0' : 'sm:border-l'
                      } ${idx > 0 ? 'lg:border-l' : ''} ${
                        isLastOdd2 ? 'col-span-2' : ''
                      } ${isLastRem3 ? 'sm:col-span-2 lg:col-span-1' : 'sm:col-span-1'}`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[13px] font-bold tracking-tight">{fx.code}</span>
                        <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          ×{fx.rate_per_usd}
                        </span>
                      </div>
                      <div
                        className="num text-[15.5px] xl:text-[16.5px] font-semibold tracking-tight truncate"
                        title={privacy ? undefined : `${fx.symbol}${fx.total_nav.toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
                      >
                        {privacy ? '••••' : `${fx.symbol}${fx.total_nav.toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
                      </div>
                      {fx.code !== 'USD' ? (
                        <div className="text-[11px] num truncate" style={{ color: 'var(--text-muted)' }}>
                          ±5%汇兑: {privacy ? '••••' : `${fx.symbol}${fmtInt(fx.fx_shock_5pct_impact)}`}
                        </div>
                      ) : (
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                          基准记账本位币
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
  );
};
