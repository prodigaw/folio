import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Bell,
  Bot,
  Calculator,
  Copy,
  Download,
  Flame,
  Plus,
  RefreshCw,
  Scale,
  Scissors,
  Share2,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import {
  useAlertsQuery,
  useBriefingQuery,
  useShareCardQuery,
  useStressTestQuery,
  useTaxHarvestQuery,
} from '../hooks/useAppQueries';
import type {
  AlertChannel,
  AlertRuleKind,
  CurveRange,
  OptionOverlayResult,
  RebalancePlan,
  StateResponse,
} from '../types/api';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { fmtMoney, fmtPct, fmtPrice, fmtQty, fmtRelativeTime } from '../utils/format';
import { Badge, Button, Card, EmptyState, PageHeaderCard, SegmentedControl } from '../components/ui/Primitives';

type LabTab = 'harvest' | 'rebalance' | 'stress' | 'alerts' | 'copilot';
const LAB_TABS: LabTab[] = ['harvest', 'rebalance', 'stress', 'alerts', 'copilot'];

export const LabPage: React.FC<{
  state?: StateResponse;
  isDemo: boolean;
  canTrade: boolean;
  onOpenTrade: (draft?: TradeDraft) => void;
}> = ({ state, isDemo, canTrade, onOpenTrade }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { privacy, toast } = usePreferences();

  const rawTab = searchParams.get('tab') as LabTab | null;
  const tab: LabTab = rawTab && LAB_TABS.includes(rawTab) ? rawTab : 'harvest';
  const setTab = (next: LabTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'harvest') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const positions = state?.portfolio?.positions ?? [];

  // --- Tab 1: Tax-Loss Harvesting ---
  const [stRate, setStRate] = useState(35);
  const [ltRate, setLtRate] = useState(15);
  const { data: harvest, isLoading: harvestLoading } = useTaxHarvestQuery(stRate, ltRate, tab === 'harvest');

  // --- Tab 2: Multi-Broker Rebalancer ---
  const [targetWeights, setTargetWeights] = useState<Record<string, number>>({});
  const [extraCash, setExtraCash] = useState(2000);
  const [driftThreshold, setDriftThreshold] = useState(1.0);
  const [preferIbkr, setPreferIbkr] = useState(true);
  const [rebalPlan, setRebalPlan] = useState<RebalancePlan | null>(null);
  const [rebalBusy, setRebalBusy] = useState(false);

  useEffect(() => {
    if (positions.length > 0 && Object.keys(targetWeights).length === 0) {
      const init: Record<string, number> = {};
      const eq = Math.round((90 / positions.length) * 10) / 10;
      for (const p of positions) {
        init[p.symbol] = p.weight ? Math.round(p.weight * 10) / 10 : eq;
      }
      setTargetWeights(init);
    }
  }, [positions, targetWeights]);

  const targetSum = useMemo(
    () => Math.round(Object.values(targetWeights).reduce((acc, v) => acc + (Number(v) || 0), 0) * 10) / 10,
    [targetWeights]
  );

  const runRebalance = async () => {
    setRebalBusy(true);
    try {
      const targets = Object.entries(targetWeights)
        .filter(([, w]) => w >= 0)
        .map(([symbol, target_weight]) => ({ symbol, target_weight }));
      const plan = await api.labRebalance({
        targets,
        extra_cash: extraCash,
        drift_threshold: driftThreshold,
        prefer_ibkr_fractional: preferIbkr,
      });
      setRebalPlan(plan);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '计算再平衡方案失败', 'danger');
    } finally {
      setRebalBusy(false);
    }
  };

  // --- Tab 3: Stress Test & Monte Carlo ---
  const { data: stress, isLoading: stressLoading } = useStressTestQuery(tab === 'stress');

  // --- Tab 4: Multi-Channel Alerts ---
  const { data: alertsData, isLoading: alertsLoading } = useAlertsQuery(tab === 'alerts');
  const [newSym, setNewSym] = useState(positions[0]?.symbol || 'NVDA');
  const [newKind, setNewKind] = useState<AlertRuleKind>('PRICE_ABOVE');
  const [newThreshold, setNewThreshold] = useState('150');
  const [newChannel, setNewChannel] = useState<AlertChannel>('in_app');
  const [newWebhook, setNewWebhook] = useState('');
  const [newNote, setNewNote] = useState('');
  const [alertBusy, setAlertBusy] = useState(false);

  const handleAddAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDemo) {
      toast('访客演示模式为只读，登录后可创建实时告警规则', 'info');
      return;
    }
    setAlertBusy(true);
    try {
      await api.alertSave({
        symbol: newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW' ? '' : newSym.toUpperCase(),
        kind: newKind,
        threshold: Number(newThreshold) || 0,
        channel: newChannel,
        webhook_url: newChannel === 'in_app' ? '' : newWebhook.trim(),
        note: newNote.trim(),
        enabled: true,
        cooldown_sec: 1800,
      });
      setNewNote('');
      await qc.invalidateQueries({ queryKey: ['alerts'] });
      toast('已保存告警规则并纳入后台巡检', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '保存告警失败', 'danger');
    } finally {
      setAlertBusy(false);
    }
  };

  const handleDeleteAlert = async (id: string) => {
    if (isDemo) return;
    try {
      await api.alertDelete(id);
      await qc.invalidateQueries({ queryKey: ['alerts'] });
      toast('已删除告警规则', 'info');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '删除失败', 'danger');
    }
  };

  const handleEvalAlerts = async () => {
    if (isDemo) {
      toast('访客模式下仅展示示例规则', 'info');
      return;
    }
    setAlertBusy(true);
    try {
      const res = await api.alertEvaluate();
      await qc.invalidateQueries({ queryKey: ['alerts'] });
      toast(res.count > 0 ? `已触发 ${res.count} 条告警并推送` : '所有告警规则均在安全阈值内', res.count > 0 ? 'warning' : 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '评估告警失败', 'danger');
    } finally {
      setAlertBusy(false);
    }
  };

  // --- Tab 5: AI Briefing, Option Overlay, FX & Share Card ---
  const [shareRange, setShareRange] = useState<CurveRange>('1m');
  const { data: briefing, isLoading: briefingLoading, refetch: refetchBriefing } = useBriefingQuery(tab === 'copilot');
  const { data: shareCard } = useShareCardQuery(shareRange, tab === 'copilot');
  const [optSym, setOptSym] = useState(positions[0]?.symbol || 'NVDA');
  const [optStrategy, setOptStrategy] = useState<'COVERED_CALL' | 'CASH_SECURED_PUT'>('COVERED_CALL');
  const [optSpot, setOptSpot] = useState(String(positions[0]?.last_price ?? 140));
  const [optStrike, setOptStrike] = useState(String(Math.round((positions[0]?.last_price ?? 140) * 1.07)));
  const [optDte, setOptDte] = useState('30');
  const [optIv, setOptIv] = useState('42');
  const [optContracts, setOptContracts] = useState('1');
  const [optResult, setOptResult] = useState<OptionOverlayResult | null>(null);

  const runOptionCalc = async () => {
    try {
      const res = await api.labOptionOverlay({
        symbol: optSym.toUpperCase(),
        strategy: optStrategy,
        spot_price: Number(optSpot) || 100,
        strike: Number(optStrike) || 105,
        dte_days: Number(optDte) || 30,
        iv_pct: Number(optIv) || 35,
        contracts: Number(optContracts) || 1,
      });
      setOptResult(res);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '期权测算失败', 'danger');
    }
  };

  const copyMcpContext = async () => {
    if (!briefing?.mcp_context) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(briefing.mcp_context, null, 2));
      toast('已复制结构化 MCP 组合上下文 JSON', 'success');
    } catch {
      toast('浏览器剪贴板权限受限，请手动复制', 'warning');
    }
  };

  const downloadShareCardSvg = () => {
    if (!shareCard) return;
    const rows = shareCard.top_holdings
      .map(
        (h, i) =>
          `<text x="36" y="${250 + i * 26}" fill="#e2e8f0" font-size="13" font-family="monospace">${h.name.padEnd(8, ' ')} ${h.weight_pct.toFixed(1)}%  (${(h.return_pct ?? 0) >= 0 ? '+' : ''}${(h.return_pct ?? 0).toFixed(1)}%)</text>`
      )
      .join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="440" viewBox="0 0 640 440">
      <rect width="640" height="440" rx="20" fill="#0f131a"/>
      <rect x="16" y="16" width="608" height="408" rx="14" fill="none" stroke="#263042" stroke-width="1.5"/>
      <text x="36" y="54" fill="#60a5fa" font-size="14" font-weight="700" font-family="sans-serif">FOLIO WORKSTATION v4 · VERIFIED PERFORMANCE CARD</text>
      <text x="36" y="80" fill="#94a3b8" font-size="12" font-family="sans-serif">区间: ${shareCard.range.toUpperCase()} · 持仓数: ${shareCard.holding_count} · 现金仓位: ${shareCard.cash_ratio_pct.toFixed(1)}% · 零金额脱敏</text>
      <text x="36" y="138" fill="${shareCard.twr_pct >= 0 ? '#10b981' : '#f87171'}" font-size="40" font-weight="800" font-family="monospace">${shareCard.twr_pct >= 0 ? '+' : ''}${shareCard.twr_pct.toFixed(2)}%</text>
      <text x="270" y="122" fill="#94a3b8" font-size="12" font-family="sans-serif">Alpha vs ${shareCard.benchmark_symbol}</text>
      <text x="270" y="144" fill="#f8fafc" font-size="18" font-weight="700" font-family="monospace">${shareCard.alpha_pct != null ? `${shareCard.alpha_pct >= 0 ? '+' : ''}${shareCard.alpha_pct.toFixed(2)}%` : '—'}</text>
      <text x="430" y="122" fill="#94a3b8" font-size="12" font-family="sans-serif">最大回撤 / 胜率</text>
      <text x="430" y="144" fill="#f8fafc" font-size="18" font-weight="700" font-family="monospace">${shareCard.max_drawdown_pct.toFixed(2)}% / ${shareCard.win_rate_pct.toFixed(0)}%</text>
      <line x1="36" y1="176" x2="604" y2="176" stroke="#263042"/>
      <text x="36" y="206" fill="#94a3b8" font-size="12" font-weight="700" font-family="sans-serif">核心重仓结构（仅权重与收益率）</text>
      ${rows}
      <text x="36" y="408" fill="#64748b" font-size="11" font-family="sans-serif">Generated ${shareCard.generated_at.slice(0, 10)} · Folio Workstation</text>
    </svg>`;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `folio-performance-${shareCard.range}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    toast('已导出零金额脱敏业绩名片 SVG', 'success');
  };

  return (
    <div className="space-y-4 pb-16">
      <PageHeaderCard<LabTab>
        title="策略、风控与 AI 实验室"
        subtitle="税损收割与 30 天清洗交易扫描 · 多券商智能再平衡 · 极端危机压测与蒙特卡洛 · 多通道告警 · AI 归因简报与期权/汇率测算"
        badge={
          <Badge tone="info">
            <Sparkles className="h-3 w-3 mr-1" /> Strategy & Risk Lab
          </Badge>
        }
        activeTab={tab}
        onTabChange={setTab}
        tabAriaLabel="策略实验室功能切换"
        tabs={[
          { value: 'harvest', label: '税损收割', icon: <Scissors className="h-3.5 w-3.5" /> },
          { value: 'rebalance', label: '智能再平衡', icon: <Scale className="h-3.5 w-3.5" /> },
          { value: 'stress', label: '压测与蒙特卡洛', icon: <Flame className="h-3.5 w-3.5" /> },
          {
            value: 'alerts',
            label: '实时告警',
            icon: <Bell className="h-3.5 w-3.5" />,
            badge: alertsData?.rules?.length ? String(alertsData.rules.length) : undefined,
          },
          { value: 'copilot', label: 'AI 简报与工具', icon: <Bot className="h-3.5 w-3.5" /> },
        ]}
      />

      {/* TAB 1: Tax-Loss Harvesting & Wash Sale Scanner */}
      {tab === 'harvest' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricTile
              label="可收割浮亏总额"
              value={fmtMoney(harvest?.total_harvest_loss ?? 0, privacy)}
              tone={(harvest?.total_harvest_loss ?? 0) < 0 ? 'market-down' : 'neutral'}
            />
            <MetricTile
              label="净可节税额（无清洗风险）"
              value={fmtMoney(harvest?.clean_est_savings ?? 0, privacy)}
              tone="status-success"
            />
            <MetricTile
              label="浮亏税批数量"
              value={`${harvest?.candidate_count ?? 0} 笔`}
              sub={`短期 ${stRate}% / 长期 ${ltRate}%`}
            />
            <MetricTile
              label="IRS 30天清洗风险"
              value={`${harvest?.wash_sale_flagged ?? 0} 笔`}
              tone={(harvest?.wash_sale_flagged ?? 0) > 0 ? 'status-warning' : 'status-success'}
            />
          </div>

          <Card
            title="HIFO 浮亏税批扫描器 & 替代 ETF 建议"
            subtitle={harvest?.note || '扫描各券商账户开放税批，自动标识 30 天清洗交易风险并推荐替代 ETF'}
            action={
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="inline-flex items-center gap-1">
                  <span style={{ color: 'var(--text-muted)' }}>短期税率%</span>
                  <input
                    type="number"
                    min={10}
                    max={55}
                    value={stRate}
                    onChange={(e) => setStRate(Number(e.target.value) || 35)}
                    className="num w-14 rounded-lg px-2 py-1 text-xs"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                  />
                </label>
                <label className="inline-flex items-center gap-1">
                  <span style={{ color: 'var(--text-muted)' }}>长期税率%</span>
                  <input
                    type="number"
                    min={0}
                    max={35}
                    value={ltRate}
                    onChange={(e) => setLtRate(Number(e.target.value) || 15)}
                    className="num w-14 rounded-lg px-2 py-1 text-xs"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                  />
                </label>
              </div>
            }
          >
            {harvestLoading ? (
              <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                正在扫描 HIFO 税批与近 30 天买单流水…
              </div>
            ) : !harvest || harvest.candidates.length === 0 ? (
              <EmptyState
                title="暂无需要收割的浮亏税批"
                description="你的所有开放批次当前均处于浮盈或微幅波动状态，无需执行税损收割。"
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                      <th className="py-2 pr-3">标的 / 账户</th>
                      <th className="py-2 pr-3">开仓日 / 期限</th>
                      <th className="py-2 pr-3 text-right">股数 / 成本 → 现价</th>
                      <th className="py-2 pr-3 text-right">未实现亏损</th>
                      <th className="py-2 pr-3 text-right">预计节税</th>
                      <th className="py-2 pr-3">30天清洗风险 / 替代 ETF</th>
                      <th className="py-2 text-right">动作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                    {harvest.candidates.map((c) => (
                      <tr key={c.lot_id} className="hover:bg-[var(--surface-hover)]">
                        <td className="py-2.5 pr-3">
                          <div className="font-bold">{c.symbol}</div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {c.account_label} · {c.broker.toUpperCase()}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="num">{c.open_date}</div>
                          <Badge tone={c.term === 'LONG' ? 'info' : 'warning'}>
                            {c.term === 'LONG' ? '长期 >1年' : `短期 ${c.holding_days}天`}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-3 text-right num">
                          <div>{fmtQty(c.quantity)} 股</div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {fmtPrice(c.unit_cost)} → {fmtPrice(c.current_price)}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 text-right num font-semibold" style={{ color: 'var(--market-down)' }}>
                          <div>{fmtMoney(c.unrealized_loss, privacy)}</div>
                          <div className="text-[11px]">{fmtPct(c.loss_pct)}</div>
                        </td>
                        <td className="py-2.5 pr-3 text-right num font-bold" style={{ color: 'var(--status-success)' }}>
                          {fmtMoney(c.est_tax_savings, privacy)}
                        </td>
                        <td className="py-2.5 pr-3 max-w-[260px]">
                          {c.wash_sale_risk ? (
                            <div className="text-[11px] font-medium" style={{ color: 'var(--status-danger)' }}>
                              ⚠ {c.wash_sale_reason}
                            </div>
                          ) : (
                            <Badge tone="success">安全可收割</Badge>
                          )}
                          <div className="mt-1 flex flex-wrap gap-1">
                            {c.replacement_tickers.map((rt) => (
                              <span
                                key={rt}
                                className="rounded px-1.5 py-0.5 text-[10px] font-mono"
                                style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                              >
                                替代: {rt}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="py-2.5 text-right">
                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={!canTrade}
                            onClick={() =>
                              onOpenTrade({
                                symbol: c.symbol,
                                side: 'SELL',
                                quantity: c.fractional_supported ? c.quantity : Math.max(1, Math.floor(c.quantity)),
                                account_hash: c.account_id,
                              })
                            }
                          >
                            预检卖出
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 2: Multi-Broker Target Weight Rebalancer */}
      {tab === 'rebalance' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5">
            <Card
              title="目标权重与新入金设定"
              subtitle="自动区分 Schwab 整股约束与 IBKR 碎股/按金额下单能力"
              action={
                <Badge tone={targetSum > 100 ? 'danger' : 'info'}>
                  权重合计 {targetSum}% (现金 {Math.max(0, Math.round((100 - targetSum) * 10) / 10)}%)
                </Badge>
              }
            >
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>模拟追加现金 (USD)</span>
                    <input
                      type="number"
                      min={0}
                      step={500}
                      value={extraCash}
                      onChange={(e) => setExtraCash(Number(e.target.value) || 0)}
                      className="num w-full rounded-xl px-3 py-1.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>偏离触发阈值 (%)</span>
                    <input
                      type="number"
                      min={0.2}
                      max={15}
                      step={0.5}
                      value={driftThreshold}
                      onChange={(e) => setDriftThreshold(Number(e.target.value) || 1)}
                      className="num w-full rounded-xl px-3 py-1.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                </div>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preferIbkr}
                    onChange={(e) => setPreferIbkr(e.target.checked)}
                  />
                  <span>优先将买入路由至 IBKR 账户（启用按金额/碎股精准对齐）</span>
                </label>

                <div className="max-h-[340px] overflow-y-auto space-y-2 pr-1">
                  {positions.map((p) => (
                    <div
                      key={p.symbol}
                      className="flex items-center justify-between gap-2 rounded-xl px-3 py-2"
                      style={{ backgroundColor: 'var(--surface-subtle)' }}
                    >
                      <div>
                        <div className="font-bold">{p.symbol}</div>
                        <div className="text-[11px] num" style={{ color: 'var(--text-muted)' }}>
                          当前 {(p.weight ?? 0).toFixed(1)}% · {fmtPrice(p.last_price)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          value={targetWeights[p.symbol] ?? 0}
                          onChange={(e) =>
                            setTargetWeights((prev) => ({
                              ...prev,
                              [p.symbol]: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                            }))
                          }
                          className="num w-20 rounded-lg px-2 py-1 text-right"
                          style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                        />
                        <span style={{ color: 'var(--text-muted)' }}>%</span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <Button variant="primary" size="sm" loading={rebalBusy} onClick={() => void runRebalance()}>
                    <Scale className="h-3.5 w-3.5" /> 生成多券商调仓计划
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (positions.length === 0) return;
                      const eq = Math.round((90 / positions.length) * 10) / 10;
                      const next: Record<string, number> = {};
                      positions.forEach((p) => (next[p.symbol] = eq));
                      setTargetWeights(next);
                    }}
                  >
                    等权重置 (90%)
                  </Button>
                </div>
              </div>
            </Card>
          </div>

          <div className="lg:col-span-7">
            <Card title="可执行多券商调仓指令单" subtitle="遵循 Schwab 整股与 IBKR 碎股规则，点击即可直达委托抽屉预检">
              {!rebalPlan ? (
                <EmptyState
                  title="尚未生成调仓计划"
                  description="在左侧调整各标的目标权重或输入模拟新入金，点击「生成多券商调仓计划」。"
                />
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2.5 text-xs">
                    <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div style={{ color: 'var(--text-muted)' }}>调仓后总资产</div>
                      <div className="num font-bold mt-0.5">{fmtMoney(rebalPlan.projected_total, privacy)}</div>
                    </div>
                    <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div style={{ color: 'var(--text-muted)' }}>拟买入 / 拟卖出</div>
                      <div className="num font-bold mt-0.5">
                        {fmtMoney(rebalPlan.total_buy_value, privacy)} / {fmtMoney(rebalPlan.total_sell_value, privacy)}
                      </div>
                    </div>
                    <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div style={{ color: 'var(--text-muted)' }}>预计剩余现金</div>
                      <div className="num font-bold mt-0.5">{fmtMoney(rebalPlan.est_residual_cash, privacy)}</div>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                          <th className="py-2 pr-2">标的 / 路由</th>
                          <th className="py-2 pr-2">动作</th>
                          <th className="py-2 pr-2 text-right">当前 → 目标 → 调后</th>
                          <th className="py-2 pr-2 text-right">建议股数 / 金额</th>
                          <th className="py-2 text-right">下单</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                        {rebalPlan.actions.map((a) => (
                          <tr key={a.symbol} className="hover:bg-[var(--surface-hover)]">
                            <td className="py-2 pr-2">
                              <div className="font-bold">{a.symbol}</div>
                              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                {a.account_label} · {a.note}
                              </div>
                            </td>
                            <td className="py-2 pr-2">
                              <Badge tone={a.action === 'BUY' ? 'success' : a.action === 'SELL' ? 'danger' : 'neutral'}>
                                {a.action}
                              </Badge>
                            </td>
                            <td className="py-2 pr-2 text-right num">
                              {a.current_weight.toFixed(1)}% → {a.target_weight.toFixed(1)}% → <strong>{a.after_weight.toFixed(1)}%</strong>
                            </td>
                            <td className="py-2 pr-2 text-right num">
                              {a.action === 'HOLD' ? (
                                '—'
                              ) : (
                                <>
                                  <div>{fmtQty(a.suggested_shares)} 股</div>
                                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                    {fmtMoney(a.suggested_cash, privacy)}
                                  </div>
                                </>
                              )}
                            </td>
                            <td className="py-2 text-right">
                              {a.action !== 'HOLD' && (
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  disabled={!canTrade}
                                  onClick={() =>
                                    onOpenTrade({
                                      symbol: a.symbol,
                                      side: a.action === 'BUY' ? 'BUY' : 'SELL',
                                      quantity: a.suggested_shares,
                                      account_hash: a.account_id,
                                    })
                                  }
                                >
                                  送入工单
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
      )}

      {/* TAB 3: Stress Test & Monte Carlo */}
      {tab === 'stress' && (
        <div className="space-y-4">
          {stressLoading || !stress ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              正在计算组合 Beta、VaR/CVaR 与 12 个月蒙特卡洛分位数…
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <MetricTile label="组合加权 Beta" value={stress.portfolio_beta.toFixed(2)} />
                <MetricTile label="估算年化波动率" value={`${stress.est_annual_vol_pct.toFixed(1)}%`} />
                <MetricTile label="月度 95% VaR" value={`-${fmtMoney(stress.monthly_var_95, privacy)}`} tone="market-down" />
                <MetricTile label="月度 95% CVaR" value={`-${fmtMoney(stress.monthly_cvar_95, privacy)}`} tone="status-danger" />
                <MetricTile
                  label="前三大集中度 / HHI"
                  value={`${stress.top3_weight_pct.toFixed(1)}%`}
                  sub={`HHI ${Math.round(stress.concentration_hhi)}`}
                  tone={stress.top3_weight_pct > 55 ? 'status-warning' : 'neutral'}
                />
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7">
                  <Card title="极端历史危机压力测试" subtitle="按 GICS 行业敏感度与个股 Beta 测算组合冲击与 Margin Call 预警">
                    <div className="space-y-2.5">
                      {stress.scenarios.map((sc) => (
                        <div
                          key={sc.id}
                          className="rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                          style={{ backgroundColor: 'var(--surface-subtle)' }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 font-bold">
                              <span>{sc.name}</span>
                              {sc.margin_call_risk && (
                                <Badge tone="danger">
                                  <ShieldAlert className="h-3 w-3 mr-0.5" /> Margin Call 风险
                                </Badge>
                              )}
                            </div>
                            <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {sc.description} · 最大拖累：{sc.worst_symbol || '—'} ({fmtPct(sc.worst_symbol_pct)})
                            </div>
                          </div>
                          <div className="text-right num shrink-0">
                            <div className="font-bold" style={{ color: 'var(--market-down)' }}>
                              {fmtPct(sc.portfolio_impact_pct)} ({fmtMoney(sc.impact_dollar, privacy)})
                            </div>
                            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              冲击后净值 {fmtMoney(sc.projected_nav, privacy)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </Card>
                </div>

                <div className="lg:col-span-5">
                  <Card title="12 个月蒙特卡洛分位预测带 (P10 – P90)" subtitle={stress.monte_carlo_note}>
                    <MonteCarloFanChart points={stress.monte_carlo} privacy={privacy} />
                    {stress.monte_carlo.length > 0 && (
                      <div className="grid grid-cols-3 gap-2 mt-3 text-xs text-center">
                        <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>悲观 P10 (12M)</div>
                          <div className="num font-bold mt-0.5" style={{ color: 'var(--market-down)' }}>
                            {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p10, privacy)}
                          </div>
                        </div>
                        <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>中位 P50 (12M)</div>
                          <div className="num font-bold mt-0.5">
                            {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p50, privacy)}
                          </div>
                        </div>
                        <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>乐观 P90 (12M)</div>
                          <div className="num font-bold mt-0.5" style={{ color: 'var(--market-up)' }}>
                            {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p90, privacy)}
                          </div>
                        </div>
                      </div>
                    )}
                  </Card>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 4: Multi-Channel Real-Time Alerts */}
      {tab === 'alerts' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5">
            <Card title="新建风控 / 价格告警规则" subtitle="支持站内 SSE 实时弹窗、Telegram、Bark 与通用 Webhook">
              <form onSubmit={(e) => void handleAddAlert(e)} className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>触发类型</span>
                    <select
                      value={newKind}
                      onChange={(e) => setNewKind(e.target.value as AlertRuleKind)}
                      className="w-full rounded-xl px-2.5 py-1.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    >
                      <option value="PRICE_ABOVE">股价上破 ≥ ($)</option>
                      <option value="PRICE_BELOW">股价下破 ≤ ($)</option>
                      <option value="DAY_CHG_ABOVE">日涨幅 ≥ (%)</option>
                      <option value="DAY_CHG_BELOW">日跌幅 ≥ (%)</option>
                      <option value="DRAWDOWN_EXCEEDS">组合日回撤 ≥ (%)</option>
                      <option value="MARGIN_BUFFER_BELOW">保证金缓冲 ≤ (%)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>标的代码</span>
                    <input
                      type="text"
                      disabled={newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW'}
                      value={newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW' ? 'PORTFOLIO' : newSym}
                      onChange={(e) => setNewSym(e.target.value.toUpperCase())}
                      className="w-full rounded-xl px-2.5 py-1.5 uppercase font-mono disabled:opacity-50"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>阈值 ($ 或 %)</span>
                    <input
                      type="number"
                      step="any"
                      value={newThreshold}
                      onChange={(e) => setNewThreshold(e.target.value)}
                      className="num w-full rounded-xl px-2.5 py-1.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>推送渠道</span>
                    <select
                      value={newChannel}
                      onChange={(e) => setNewChannel(e.target.value as AlertChannel)}
                      className="w-full rounded-xl px-2.5 py-1.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    >
                      <option value="in_app">站内 SSE 实时提醒</option>
                      <option value="telegram">Telegram Bot Webhook</option>
                      <option value="bark">Bark iOS 推送</option>
                      <option value="webhook">自定义 JSON Webhook</option>
                    </select>
                  </label>
                </div>

                {newChannel !== 'in_app' && (
                  <label className="block space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>Webhook 接收 URL (https://...)</span>
                    <input
                      type="url"
                      required
                      placeholder="https://api.day.app/your-key/ 或 Webhook 地址"
                      value={newWebhook}
                      onChange={(e) => setNewWebhook(e.target.value)}
                      className="w-full rounded-xl px-2.5 py-1.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                )}

                <label className="block space-y-1">
                  <span style={{ color: 'var(--text-muted)' }}>备注说明</span>
                  <input
                    type="text"
                    placeholder="例如：跌破支撑位分批建仓"
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    className="w-full rounded-xl px-2.5 py-1.5"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                  />
                </label>

                <div className="flex items-center gap-2 pt-1">
                  <Button type="submit" variant="primary" size="sm" loading={alertBusy} disabled={isDemo}>
                    <Plus className="h-3.5 w-3.5" /> 添加规则
                  </Button>
                  <Button type="button" variant="secondary" size="sm" loading={alertBusy} onClick={() => void handleEvalAlerts()}>
                    <RefreshCw className="h-3.5 w-3.5" /> 立即评估一次
                  </Button>
                </div>
              </form>
            </Card>
          </div>

          <div className="lg:col-span-7 space-y-4">
            <Card title="生效中的告警规则" subtitle="后台调度器每 30 秒（盘中）自动巡检并带冷却期防轰炸">
              {alertsLoading ? (
                <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>加载中…</div>
              ) : !alertsData?.rules?.length ? (
                <EmptyState title="尚未配置告警规则" description="可在左侧添加价格、涨跌幅、回撤或保证金安全垫告警。" />
              ) : (
                <ul className="divide-y text-xs" style={{ borderColor: 'var(--border)' }}>
                  {alertsData.rules.map((r) => (
                    <li key={r.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 font-semibold">
                          <span>{r.symbol || 'PORTFOLIO'}</span>
                          <Badge tone="info">{r.kind}</Badge>
                          <span className="num">{r.threshold}</span>
                          <Badge tone="neutral">{r.channel}</Badge>
                        </div>
                        {r.note && (
                          <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                            {r.note}
                          </div>
                        )}
                      </div>
                      {!isDemo && (
                        <Button size="xs" variant="ghost" onClick={() => void handleDeleteAlert(r.id)}>
                          <Trash2 className="h-3.5 w-3.5" style={{ color: 'var(--status-danger)' }} />
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="最近告警触发记录">
              {!alertsData?.events?.length ? (
                <div className="py-4 text-xs" style={{ color: 'var(--text-muted)' }}>暂无历史触发记录</div>
              ) : (
                <ul className="divide-y text-xs" style={{ borderColor: 'var(--border)' }}>
                  {alertsData.events.slice(0, 12).map((ev) => (
                    <li key={ev.id} className="py-2 flex items-start justify-between gap-2">
                      <div>
                        <span className="font-medium">{ev.message}</span>
                        {ev.error && (
                          <div className="text-[11px]" style={{ color: 'var(--status-danger)' }}>
                            推送失败: {ev.error}
                          </div>
                        )}
                      </div>
                      <span className="num text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {fmtRelativeTime(ev.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}

      {/* TAB 5: AI Briefing + MCP Context + Option Overlay + FX + Share Card */}
      {tab === 'copilot' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 space-y-4">
            <Card
              title={briefing?.headline || 'AI 组合归因与风控简报'}
              subtitle={`引擎：${briefing?.ai_provider || 'deterministic-engine'} · 支持一键复制 MCP 上下文 JSON`}
              action={
                <div className="flex items-center gap-1.5">
                  <Button size="xs" variant="secondary" onClick={() => void copyMcpContext()}>
                    <Copy className="h-3 w-3" /> 复制 MCP JSON
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => void refetchBriefing()}>
                    <RefreshCw className="h-3 w-3" />
                  </Button>
                </div>
              }
            >
              {briefingLoading || !briefing ? (
                <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>正在生成组合诊断简报…</div>
              ) : (
                <div className="space-y-3 text-xs">
                  {briefing.ai_narrative && (
                    <div
                      className="rounded-xl p-3 leading-relaxed"
                      style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--text)' }}
                    >
                      {briefing.ai_narrative}
                    </div>
                  )}
                  {briefing.sections.map((sec) => (
                    <div key={sec.title} className="rounded-xl p-3 space-y-1.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="font-bold flex items-center gap-2">
                        <Badge tone={sec.severity === 'danger' ? 'danger' : sec.severity === 'warning' ? 'warning' : sec.severity === 'success' ? 'success' : 'info'}>
                          {sec.title}
                        </Badge>
                      </div>
                      <ul className="list-disc pl-4 space-y-1 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {sec.bullets.map((b, idx) => (
                          <li key={idx}>{b}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card title="跨境多币种净值折算与 ±5% 汇率冲击" subtitle="面向跨境美元资产投资者的多币种购买力对照">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                {(briefing?.fx_exposure ?? []).map((fx) => (
                  <div key={fx.code} className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="font-bold flex items-center justify-between">
                      <span>{fx.code}</span>
                      <span className="num text-[10px]" style={{ color: 'var(--text-muted)' }}>×{fx.rate_per_usd}</span>
                    </div>
                    <div className="num font-bold mt-1">
                      {privacy ? '••••' : `${fx.symbol}${fx.total_nav.toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
                    </div>
                    {fx.code !== 'USD' && (
                      <div className="text-[10px] num mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        ±5%汇兑: {privacy ? '••' : `${fx.symbol}${Math.round(fx.fx_shock_5pct_impact).toLocaleString()}`}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </Card>
          </div>

          <div className="lg:col-span-5 space-y-4">
            <Card title="Covered Call / CSP 收益增强测算器 (Black-Scholes)" subtitle="纯数学测算权利金年化收益率、Delta/Theta 与指派概率">
              <div className="space-y-2.5 text-xs">
                <SegmentedControl<'COVERED_CALL' | 'CASH_SECURED_PUT'>
                  size="xs"
                  value={optStrategy}
                  onChange={setOptStrategy}
                  options={[
                    { value: 'COVERED_CALL', label: '备兑看涨 (Covered Call)' },
                    { value: 'CASH_SECURED_PUT', label: '现金担保卖沽 (CSP)' },
                  ]}
                />
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>标的</span>
                    <input
                      value={optSym}
                      onChange={(e) => setOptSym(e.target.value.toUpperCase())}
                      className="w-full rounded-lg px-2 py-1 font-mono uppercase"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>现价 ($)</span>
                    <input
                      type="number"
                      value={optSpot}
                      onChange={(e) => setOptSpot(e.target.value)}
                      className="num w-full rounded-lg px-2 py-1"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>行权价 ($)</span>
                    <input
                      type="number"
                      value={optStrike}
                      onChange={(e) => setOptStrike(e.target.value)}
                      className="num w-full rounded-lg px-2 py-1"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>到期天数</span>
                    <input
                      type="number"
                      value={optDte}
                      onChange={(e) => setOptDte(e.target.value)}
                      className="num w-full rounded-lg px-2 py-1"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>IV (%)</span>
                    <input
                      type="number"
                      value={optIv}
                      onChange={(e) => setOptIv(e.target.value)}
                      className="num w-full rounded-lg px-2 py-1"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span style={{ color: 'var(--text-muted)' }}>合约张数</span>
                    <input
                      type="number"
                      min={1}
                      value={optContracts}
                      onChange={(e) => setOptContracts(e.target.value)}
                      className="num w-full rounded-lg px-2 py-1"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    />
                  </label>
                </div>
                <Button size="sm" variant="primary" onClick={() => void runOptionCalc()}>
                  <Calculator className="h-3.5 w-3.5" /> 计算权利金与希腊字母
                </Button>

                {optResult && (
                  <div className="grid grid-cols-2 gap-2 pt-2">
                    <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div style={{ color: 'var(--text-muted)' }}>权利金 / 年化收益</div>
                      <div className="num font-bold" style={{ color: 'var(--status-success)' }}>
                        ${optResult.total_premium.toFixed(0)} · {optResult.annualized_yield_pct.toFixed(1)}%
                      </div>
                    </div>
                    <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div style={{ color: 'var(--text-muted)' }}>Delta / 指派概率</div>
                      <div className="num font-bold">
                        Δ {optResult.delta.toFixed(2)} · {optResult.assignment_prob_pct.toFixed(1)}%
                      </div>
                    </div>
                    <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div style={{ color: 'var(--text-muted)' }}>盈亏平衡价</div>
                      <div className="num font-bold">${optResult.breakeven_price.toFixed(2)}</div>
                    </div>
                    <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div style={{ color: 'var(--text-muted)' }}>日衰减 Theta</div>
                      <div className="num font-bold">${optResult.theta_per_day.toFixed(3)}/股</div>
                    </div>
                  </div>
                )}
              </div>
            </Card>

            <Card
              title="零金额脱敏业绩分享名片"
              subtitle="仅展示收益率、Alpha、最大回撤与权重比例，绝不泄露金额"
              action={
                <SegmentedControl<CurveRange>
                  size="xs"
                  value={shareRange}
                  onChange={setShareRange}
                  options={[
                    { value: '1m', label: '1M' },
                    { value: '3m', label: '3M' },
                    { value: 'ytd', label: 'YTD' },
                    { value: '1y', label: '1Y' },
                  ]}
                />
              }
            >
              {shareCard && (
                <div className="space-y-3 text-xs">
                  <div className="rounded-xl p-3.5 space-y-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="flex items-baseline justify-between">
                      <span style={{ color: 'var(--text-muted)' }}>TWR 区间收益率</span>
                      <span
                        className="num text-xl font-extrabold"
                        style={{ color: shareCard.twr_pct >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                      >
                        {fmtPct(shareCard.twr_pct)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      <span>Alpha vs {shareCard.benchmark_symbol}: {shareCard.alpha_pct != null ? fmtPct(shareCard.alpha_pct) : '—'}</span>
                      <span>最大回撤: {fmtPct(shareCard.max_drawdown_pct)}</span>
                    </div>
                  </div>
                  <Button size="sm" variant="secondary" onClick={downloadShareCardSvg}>
                    <Share2 className="h-3.5 w-3.5" /> <Download className="h-3.5 w-3.5" /> 导出脱敏业绩名片 (SVG)
                  </Button>
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
};

const MetricTile: React.FC<{
  label: string;
  value: string;
  sub?: string;
  tone?: 'neutral' | 'market-up' | 'market-down' | 'status-success' | 'status-warning' | 'status-danger';
}> = ({ label, value, sub, tone = 'neutral' }) => {
  const colorMap: Record<string, string> = {
    neutral: 'var(--text)',
    'market-up': 'var(--market-up)',
    'market-down': 'var(--market-down)',
    'status-success': 'var(--status-success)',
    'status-warning': 'var(--status-warning)',
    'status-danger': 'var(--status-danger)',
  };
  return (
    <div className="card-surface px-3.5 py-3">
      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{label}</div>
      <div className="num text-lg font-extrabold mt-0.5" style={{ color: colorMap[tone] }}>{value}</div>
      {sub && <div className="text-[11px] mt-0.5 num" style={{ color: 'var(--text-muted)' }}>{sub}</div>}
    </div>
  );
};

const MonteCarloFanChart: React.FC<{
  points: Array<{ month: number; p10: number; p25: number; p50: number; p75: number; p90: number }>;
  privacy: boolean;
}> = ({ points, privacy }) => {
  if (points.length < 2) return null;
  const W = 420;
  const H = 180;
  const padX = 28;
  const padY = 16;
  const allVals = points.flatMap((p) => [p.p10, p.p90]);
  const minV = Math.min(...allVals) * 0.96;
  const maxV = Math.max(...allVals) * 1.04;
  const span = Math.max(1, maxV - minV);
  const xAt = (m: number) => padX + (m / 12) * (W - padX * 2);
  const yAt = (v: number) => H - padY - ((v - minV) / span) * (H - padY * 2);

  const area = (upperKey: 'p90' | 'p75', lowerKey: 'p10' | 'p25') => {
    const top = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p[upperKey]).toFixed(1)}`).join(' ');
    const bot = [...points]
      .reverse()
      .map((p) => `${xAt(p.month).toFixed(1)},${yAt(p[lowerKey]).toFixed(1)}`)
      .join(' ');
    return `${top} ${bot}`;
  };
  const medianLine = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p.p50).toFixed(1)}`).join(' ');

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-44" role="img" aria-label="12个月蒙特卡洛分位预测图">
      <polygon points={area('p90', 'p10')} fill="var(--accent)" opacity="0.12" />
      <polygon points={area('p75', 'p25')} fill="var(--accent)" opacity="0.24" />
      <polyline points={medianLine} fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" />
      <text x={padX} y={H - 2} fontSize="10" fill="var(--text-muted)">现在</text>
      <text x={W - padX - 24} y={H - 2} fontSize="10" fill="var(--text-muted)">+12M</text>
      {!privacy && (
        <text x={padX} y={12} fontSize="10" fill="var(--text-muted)" className="num">
          P90: {fmtMoney(points[points.length - 1].p90, false)}
        </text>
      )}
    </svg>
  );
};
