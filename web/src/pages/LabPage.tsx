import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  Bot,
  Calculator,
  Copy,
  Download,
  Flame,
  Globe,
  Plus,
  RefreshCw,
  Scale,
  Scissors,
  Search,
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
  AggregatedPosition,
  AlertChannel,
  AlertRuleKind,
  CurveRange,
  OptionOverlayResult,
  RebalancePlan,
  StateResponse,
} from '../types/api';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import {
  directionColor,
  fmtCompactMoney,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
  fmtRelativeTime,
  fmtSignedDollar,
  maskMoneyInText,
} from '../utils/format';
import { escapeXml } from '../utils/url';
import {
  Badge,
  Button,
  Card,
  DeltaPill,
  EmptyState,
  IconButton,
  PageHeaderCard,
  SegmentedControl,
  Skeleton,
  StatTile,
  Switch,
} from '../components/ui/Primitives';
import { TickerBadge } from '../components/ui/TickerBadge';

type LabTab = 'harvest' | 'rebalance' | 'stress' | 'alerts' | 'copilot';
const LAB_TABS: LabTab[] = ['harvest', 'rebalance', 'stress', 'alerts', 'copilot'];

const ETF_TICKERS = new Set(['VOO', 'SPY', 'IVV', 'VTI', 'QQQ', 'QQQM', 'SCHD', 'VYM', 'DGRO', 'HDV', 'SGOV', 'TLT', 'DIA', 'IWM']);

const ALERT_KIND_LABEL: Record<string, string> = {
  PRICE_ABOVE: '股价上破 ≥',
  PRICE_BELOW: '股价下破 ≤',
  DAY_CHG_ABOVE: '日涨幅 ≥',
  DAY_CHG_BELOW: '日跌幅 ≥',
  DRAWDOWN_EXCEEDS: '组合回撤 ≥',
  MARGIN_BUFFER_BELOW: '保证金缓冲 ≤',
};

const ALERT_CHANNEL_LABEL: Record<string, string> = {
  in_app: '站内提醒',
  telegram: 'Telegram',
  bark: 'Bark iOS',
  webhook: 'Webhook',
};

function fmtAlertThreshold(kind: string, val: number): string {
  if (kind === 'PRICE_ABOVE' || kind === 'PRICE_BELOW') return fmtPrice(val);
  if (kind === 'DAY_CHG_BELOW' || kind === 'DRAWDOWN_EXCEEDS') return `-${Math.abs(val).toFixed(1)}%`;
  if (kind === 'DAY_CHG_ABOVE') return `+${Math.abs(val).toFixed(1)}%`;
  if (kind === 'MARGIN_BUFFER_BELOW') return `${val.toFixed(0)}%`;
  return String(val);
}

function defaultIvForSymbol(sym: string, assetType?: string): string {
  const up = sym.trim().toUpperCase();
  if (assetType === 'ETF' || ETF_TICKERS.has(up)) return '18';
  return '38';
}

function defaultAlertThreshold(kind: AlertRuleKind, price?: number | null): string {
  if (kind === 'PRICE_ABOVE') return price && price > 0 ? String(Math.round(price * 1.05)) : '150';
  if (kind === 'PRICE_BELOW') return price && price > 0 ? String(Math.round(price * 0.95)) : '100';
  if (kind === 'MARGIN_BUFFER_BELOW') return '35';
  return '3.5';
}

function redactMcpDollarFields(val: unknown): unknown {
  const secretKeyRe = /(nav|cash|value|cost|loss|gain|pl|buying_power|notional|savings|dollar|amount|dividend|equity|margin|var_|cvar_|quantity|shares|basis|liquidity|interest|debt)/i;
  if (Array.isArray(val)) return val.map(redactMcpDollarFields);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (secretKeyRe.test(k)) {
        out[k] = '[REDACTED_PRIVACY_MODE]';
      } else {
        out[k] = redactMcpDollarFields(v);
      }
    }
    return out;
  }
  if (typeof val === 'string') {
    return maskMoneyInText(val);
  }
  return val;
}

function formatAccountBrokerSubtitle(accountLabel: string, broker: string): string {
  const bUp = (broker || '').toUpperCase();
  if (!bUp || accountLabel.toUpperCase().includes(bUp)) return accountLabel;
  return `${accountLabel} · ${bUp}`;
}

function readCssToken(name: string, fallback: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

function parseStrictNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function formatWeightDraft(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function assetWeightPct(p: AggregatedPosition, totalAssets: number): number {
  if (totalAssets > 0 && p.market_value != null && p.market_value >= 0) {
    return (p.market_value / totalAssets) * 100;
  }
  return p.weight ?? 0;
}

function buildAssetWeightDrafts(positions: AggregatedPosition[], totalAssets: number): Record<string, string> {
  if (positions.length === 0) return {};
  const entries = positions.map((p) => ({
    symbol: p.symbol,
    w: Math.max(0, Math.round(assetWeightPct(p, totalAssets) * 10) / 10),
  }));
  const sum = Math.round(entries.reduce((acc, item) => acc + item.w, 0) * 10) / 10;
  if (sum > 100) {
    let maxIdx = 0;
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].w > entries[maxIdx].w) maxIdx = i;
    }
    const excess = Math.round((sum - 100) * 10) / 10;
    entries[maxIdx].w = Math.max(0, Math.round((entries[maxIdx].w - excess) * 10) / 10);
  }
  const out: Record<string, string> = {};
  for (const item of entries) {
    out[item.symbol] = formatWeightDraft(item.w);
  }
  return out;
}

export const LabPage: React.FC<{
  state?: StateResponse;
  isDemo: boolean;
  canTrade: boolean;
  onOpenTrade: (draft?: TradeDraft) => void;
}> = ({ state, isDemo, canTrade, onOpenTrade }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { privacy, accountScope, toast } = usePreferences();

  const rawTab = searchParams.get('tab') as LabTab | null;
  const tab: LabTab = rawTab && LAB_TABS.includes(rawTab) ? rawTab : 'harvest';
  const setTab = (next: LabTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'harvest') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  // Scope positions & total assets to the global topbar account selector!
  const scopedPortfolio = useMemo(() => {
    const pf = state?.portfolio;
    const allPos = pf?.positions ?? [];
    if (!pf || !accountScope || accountScope === 'ALL') {
      const tot = pf ? (pf.total_assets > 0 ? pf.total_assets : (pf.market_value ?? 0) + (pf.cash ?? 0)) : 0;
      return { positions: allPos, totalAssets: tot, cash: pf?.cash ?? 0 };
    }
    let mv = 0;
    const filtered: AggregatedPosition[] = [];
    for (const p of allPos) {
      const subLots = (p.lots ?? []).filter((l) => l.account === accountScope || l.account_id === accountScope);
      if (subLots.length === 0) continue;
      const lotQty = subLots.reduce((s, l) => s + l.quantity, 0);
      const lotMV = subLots.reduce((s, l) => s + (l.market_value ?? 0), 0);
      const lotCost = subLots.reduce((s, l) => s + l.cost_basis, 0);
      mv += lotMV;
      filtered.push({
        ...p,
        quantity: lotQty,
        market_value: lotMV,
        cost_basis: lotCost,
        avg_cost: lotQty > 0 ? lotCost / lotQty : p.avg_cost,
        lots: subLots,
      });
    }
    const cash = pf.cash_detail?.by_account?.[accountScope] ?? 0;
    const tot = mv + cash;
    const withW = filtered.map((p) => ({
      ...p,
      weight: mv > 0 && p.market_value != null ? Math.round((p.market_value / mv) * 10000) / 100 : p.weight,
    }));
    return { positions: withW, totalAssets: tot, cash };
  }, [state?.portfolio, accountScope]);

  const positions = scopedPortfolio.positions;
  const totalAssets = scopedPortfolio.totalAssets;
  const currentCashPct = useMemo(
    () => (totalAssets > 0 ? Math.max(0, (scopedPortfolio.cash / totalAssets) * 100) : 0),
    [scopedPortfolio.cash, totalAssets]
  );

  // --- Tab 1: Tax-Loss Harvesting (strict draft validation + error state) ---
  const [stRateText, setStRateText] = useState('35');
  const [ltRateText, setLtRateText] = useState('15');
  const [appliedStRate, setAppliedStRate] = useState(35);
  const [appliedLtRate, setAppliedLtRate] = useState(15);

  const stRateNum = parseStrictNumber(stRateText);
  const ltRateNum = parseStrictNumber(ltRateText);
  const stRateErr =
    stRateNum === null || stRateNum < 0 || stRateNum > 55 ? '短期税率须在 0%–55% 之间' : '';
  const ltRateErr =
    ltRateNum === null || ltRateNum < 0 || ltRateNum > 35 ? '长期税率须在 0%–35% 之间' : '';

  useEffect(() => {
    if (!stRateErr && stRateNum !== null) setAppliedStRate(stRateNum);
  }, [stRateErr, stRateNum]);

  useEffect(() => {
    if (!ltRateErr && ltRateNum !== null) setAppliedLtRate(ltRateNum);
  }, [ltRateErr, ltRateNum]);

  const {
    data: harvest,
    isLoading: harvestLoading,
    isError: harvestError,
    error: harvestErrObj,
    refetch: refetchHarvest,
  } = useTaxHarvestQuery(appliedStRate, appliedLtRate, accountScope, tab === 'harvest');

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
    if (positions.length > 0 && Object.keys(targetWeightTexts).length === 0) {
      setTargetWeightTexts(buildAssetWeightDrafts(positions, totalAssets));
    }
  }, [positions, totalAssets, targetWeightTexts, accountScope]);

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
    const q = rebalSearch.trim().toLowerCase();
    if (!q) return positions;
    return positions.filter(
      (p) =>
        p.symbol.toLowerCase().includes(q) ||
        (p.cn_name || '').toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q)
    );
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

  // --- Tab 3: Stress Test & Monte Carlo ---
  const {
    data: stress,
    isLoading: stressLoading,
    isError: stressError,
    error: stressErrObj,
    refetch: refetchStress,
  } = useStressTestQuery(accountScope, tab === 'stress');

  // --- Tab 4: Multi-Channel Alerts (preload count so tab badge never jumps on click) ---
  const {
    data: alertsData,
    isLoading: alertsLoading,
    isError: alertsError,
    error: alertsErrObj,
    refetch: refetchAlerts,
  } = useAlertsQuery(true);
  const [newSym, setNewSym] = useState(positions[0]?.symbol || 'NVDA');
  const [newKind, setNewKind] = useState<AlertRuleKind>('PRICE_ABOVE');
  const [newThreshold, setNewThreshold] = useState(() =>
    defaultAlertThreshold('PRICE_ABOVE', positions[0]?.last_price)
  );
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
    const thr = parseStrictNumber(newThreshold);
    if (thr === null || thr <= 0) {
      toast('请输入大于 0 的有效告警阈值', 'warning');
      return;
    }
    setAlertBusy(true);
    try {
      await api.alertSave({
        symbol: newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW' ? '' : newSym.toUpperCase(),
        kind: newKind,
        threshold: thr,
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

  // --- Tab 5: Intelligent Briefing, Option Overlay (Scheme B), FX & Share Card ---
  const [shareRange, setShareRange] = useState<CurveRange>('1m');
  const {
    data: briefing,
    isLoading: briefingLoading,
    isError: briefingError,
    error: briefingErrObj,
    refetch: refetchBriefing,
  } = useBriefingQuery(accountScope, tab === 'copilot');
  const {
    data: shareCard,
    isLoading: shareCardLoading,
    isError: shareCardError,
    error: shareCardErrObj,
    refetch: refetchShareCard,
  } = useShareCardQuery(shareRange, accountScope, tab === 'copilot');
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
  const [optResult, setOptResult] = useState<OptionOverlayResult | null>(null);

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

  const downloadShareCardSvg = () => {
    if (!shareCard) return;
    const svgBg = readCssToken('--surface', 'rgb(15, 17, 22)');
    const svgBorder = readCssToken('--border-strong', 'rgba(255, 255, 255, 0.14)');
    const svgAccent = readCssToken('--accent', 'rgb(139, 125, 255)');
    const svgText = readCssToken('--text', 'rgb(244, 245, 247)');
    const svgSecondary = readCssToken('--text-secondary', 'rgb(163, 169, 182)');
    const svgMuted = readCssToken('--text-muted', 'rgb(108, 115, 131)');
    const svgUp = readCssToken('--market-up', 'rgb(34, 211, 154)');
    const svgDown = readCssToken('--market-down', 'rgb(255, 92, 108)');
    const heroColor = shareCard.twr_pct >= 0 ? svgUp : svgDown;

    const rows = shareCard.top_holdings
      .map(
        (h, i) =>
          `<text x="36" y="${250 + i * 26}" fill="${escapeXml(svgText)}" font-size="13" font-family="monospace">${escapeXml(h.name.padEnd(8, ' '))} ${h.weight_pct.toFixed(1)}%  (${(h.return_pct ?? 0) >= 0 ? '+' : ''}${(h.return_pct ?? 0).toFixed(1)}%)</text>`
      )
      .join('');
    const safeRange = escapeXml(shareCard.range.toUpperCase());
    const safeBench = escapeXml(shareCard.benchmark_symbol);
    const safeDate = escapeXml(shareCard.generated_at.slice(0, 10));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="440" viewBox="0 0 640 440">
      <rect width="640" height="440" rx="20" fill="${escapeXml(svgBg)}"/>
      <rect x="16" y="16" width="608" height="408" rx="14" fill="none" stroke="${escapeXml(svgBorder)}" stroke-width="1.5"/>
      <text x="36" y="54" fill="${escapeXml(svgAccent)}" font-size="14" font-weight="700" font-family="sans-serif">FOLIO WORKSTATION v4 · VERIFIED PERFORMANCE CARD</text>
      <text x="36" y="80" fill="${escapeXml(svgSecondary)}" font-size="12" font-family="sans-serif">区间: ${safeRange} · 持仓数: ${shareCard.holding_count} · 现金仓位: ${shareCard.cash_ratio_pct.toFixed(1)}% · 零金额脱敏</text>
      <text x="36" y="138" fill="${escapeXml(heroColor)}" font-size="40" font-weight="800" font-family="monospace">${shareCard.twr_pct >= 0 ? '+' : ''}${shareCard.twr_pct.toFixed(2)}%</text>
      <text x="270" y="122" fill="${escapeXml(svgSecondary)}" font-size="12" font-family="sans-serif">Alpha vs ${safeBench}</text>
      <text x="270" y="144" fill="${escapeXml(svgText)}" font-size="18" font-weight="700" font-family="monospace">${shareCard.alpha_pct != null ? `${shareCard.alpha_pct >= 0 ? '+' : ''}${shareCard.alpha_pct.toFixed(2)}%` : '—'}</text>
      <text x="430" y="122" fill="${escapeXml(svgSecondary)}" font-size="12" font-family="sans-serif">最大回撤 / 胜率</text>
      <text x="430" y="144" fill="${escapeXml(svgText)}" font-size="18" font-weight="700" font-family="monospace">${shareCard.max_drawdown_pct.toFixed(2)}% / ${shareCard.win_rate_pct.toFixed(0)}%</text>
      <line x1="36" y1="176" x2="604" y2="176" stroke="${escapeXml(svgBorder)}"/>
      <text x="36" y="206" fill="${escapeXml(svgSecondary)}" font-size="12" font-weight="700" font-family="sans-serif">核心重仓结构（仅权重与收益率）</text>
      ${rows}
      <text x="36" y="408" fill="${escapeXml(svgMuted)}" font-size="11" font-family="sans-serif">Generated ${safeDate} · Folio Workstation</text>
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
    <div className="space-y-5 pb-12">
      <PageHeaderCard<LabTab>
        title="策略、风控与诊断实验室"
        subtitle="HIFO 洗售扫描 · 多券商智能再平衡 · 极端压测与蒙特卡洛 · 实时告警 · 诊断简报与收益测算"
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="accent">
              <Sparkles className="h-3 w-3 mr-0.5" /> Strategy & Risk Lab
            </Badge>
            {accountScope !== 'ALL' && (
              <Badge tone="info" dot>
                当前口径：{accountScope}
              </Badge>
            )}
          </div>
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
            badgeTone: 'accent',
          },
          { value: 'copilot', label: '简报与测算', icon: <Bot className="h-3.5 w-3.5" /> },
        ]}
      />

      {/* TAB 1: Tax-Loss Harvesting & Wash Sale Scanner */}
      {tab === 'harvest' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <MetricTile
              label="净可节税额（无洗售风险）"
              value={harvestError ? '—' : fmtMoney(harvest?.clean_est_savings ?? 0, privacy)}
              tone="status-success"
              hero
              sub="排除近 30 天买单批次后净省税"
            />
            <MetricTile
              label="可收割浮亏总额"
              value={harvestError ? '—' : fmtMoney(harvest?.total_harvest_loss ?? 0, privacy)}
              tone={!harvestError && (harvest?.total_harvest_loss ?? 0) < 0 ? 'market-down' : 'neutral'}
              sub="按 HIFO 高成本批次优先口径"
            />
            <MetricTile
              label="浮亏税批数量"
              value={harvestError ? '—' : `${harvest?.candidate_count ?? 0} 笔`}
              sub={`短期 ${appliedStRate}% / 长期 ${appliedLtRate}%`}
            />
            <MetricTile
              label="IRS 30天洗售风险"
              value={harvestError ? '—' : `${harvest?.wash_sale_flagged ?? 0} 笔`}
              tone={
                harvestError
                  ? 'neutral'
                  : (harvest?.wash_sale_flagged ?? 0) > 0
                  ? 'status-warning'
                  : 'status-success'
              }
              sub={
                harvestError
                  ? '数据加载失败，请重试'
                  : (harvest?.wash_sale_flagged ?? 0) > 0
                  ? '存在近期同标的买入'
                  : '已确认：全部批次均可安全收割'
              }
            />
          </div>

          <Card
            icon={<Scissors className="h-4 w-4" />}
            title="HIFO 浮亏税批扫描器 & 替代 ETF 建议"
            subtitle={harvest?.note || '扫描各券商账户开放税批，自动标识 30 天洗售（Wash Sale）风险并推荐替代 ETF'}
            action={
              <div className="flex flex-col items-end gap-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label
                    className="inline-flex items-center gap-2 rounded-xl px-3 h-9"
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      boxShadow: stRateErr ? 'inset 0 0 0 1px var(--status-danger)' : 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>短期税率%</span>
                    <input
                      type="number"
                      min={10}
                      max={55}
                      step={1}
                      aria-label="短期税率"
                      aria-invalid={Boolean(stRateErr)}
                      value={stRateText}
                      onChange={(e) => setStRateText(e.target.value)}
                      className="num w-12 bg-transparent text-right text-[13px] font-semibold outline-none"
                    />
                  </label>
                  <label
                    className="inline-flex items-center gap-2 rounded-xl px-3 h-9"
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      boxShadow: ltRateErr ? 'inset 0 0 0 1px var(--status-danger)' : 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>长期税率%</span>
                    <input
                      type="number"
                      min={0}
                      max={35}
                      step={1}
                      aria-label="长期税率"
                      aria-invalid={Boolean(ltRateErr)}
                      value={ltRateText}
                      onChange={(e) => setLtRateText(e.target.value)}
                      className="num w-12 bg-transparent text-right text-[13px] font-semibold outline-none"
                    />
                  </label>
                </div>
                {(stRateErr || ltRateErr) && (
                  <span role="alert" className="text-[11px] font-medium" style={{ color: 'var(--status-danger)' }}>
                    {stRateErr || ltRateErr}
                  </span>
                )}
              </div>
            }
          >
            {harvestLoading ? (
              <div className="space-y-3 py-2">
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
                <div className="text-center text-xs pt-1" style={{ color: 'var(--text-muted)' }}>
                  正在扫描 HIFO 税批与近 30 天买单流水…
                </div>
              </div>
            ) : harvestError ? (
              <QueryErrorPanel
                title="无法加载税损收割扫描结果"
                message={harvestErrObj instanceof Error ? harvestErrObj.message : '接口请求异常，暂无法确认是否存在浮亏税批'}
                onRetry={() => void refetchHarvest()}
              />
            ) : !harvest || harvest.candidates.length === 0 ? (
              <EmptyState
                icon={<Scissors className="h-6 w-6" />}
                title="已确认：暂无需要收割的浮亏税批"
                description="已扫描全部开放税务批次，当前均处于浮盈或微幅波动状态，无需执行税损收割。"
              />
            ) : (
              <>
                {/* Mobile stacked tax-lot cards */}
                <div className="md:hidden space-y-3">
                  {harvest.candidates.map((c) => (
                    <div
                      key={c.lot_id}
                      className="rounded-2xl p-4 space-y-3"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TickerBadge symbol={c.symbol} size="sm" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <Link
                                to={`/research/${encodeURIComponent(c.symbol)}`}
                                className="num text-[16px] font-bold tracking-tight hover:underline"
                              >
                                {c.symbol}
                              </Link>
                              <Badge tone={c.term === 'LONG' ? 'info' : 'warning'}>
                                {c.term === 'LONG' ? '长期 >1年' : `短期 ${c.holding_days}天`}
                              </Badge>
                            </div>
                            <div className="text-[12px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                              {formatAccountBrokerSubtitle(c.account_label, c.broker)} · {c.open_date}
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="num text-[16px] font-semibold" style={{ color: 'var(--market-down)' }}>
                            {fmtMoney(c.unrealized_loss, privacy)}
                          </div>
                          <DeltaPill value={c.loss_pct} text={fmtPct(c.loss_pct)} className="mt-1" />
                        </div>
                      </div>

                      <div
                        className="grid grid-cols-2 gap-3 rounded-xl p-3 text-[12px]"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>股数 / 成本 → 现价</div>
                          <div className="num font-semibold mt-0.5">{fmtQty(c.quantity, privacy)} 股</div>
                          <div className="num text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                            {privacy ? '••••' : fmtPrice(c.unit_cost)} → {fmtPrice(c.current_price)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div style={{ color: 'var(--text-muted)' }}>预计节税</div>
                          <div className="num text-[17px] font-bold mt-0.5" style={{ color: 'var(--status-success)' }}>
                            {fmtMoney(c.est_tax_savings, privacy)}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="space-y-1.5 min-w-0 flex-1">
                          {c.wash_sale_risk ? (
                            <div className="inline-flex items-center gap-1 text-[12px] font-medium" style={{ color: 'var(--status-danger)' }}>
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              <span>{c.wash_sale_reason}</span>
                            </div>
                          ) : (
                            <Badge tone="success" dot>
                              安全可收割
                            </Badge>
                          )}
                          {c.replacement_tickers.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {c.replacement_tickers.map((rt) => (
                                <Link
                                  key={rt}
                                  to={`/research/${encodeURIComponent(rt)}`}
                                  className="rounded-full px-2.5 py-0.5 text-[11px] mono hover:underline"
                                  style={{ backgroundColor: 'var(--surface-inset)', color: 'var(--accent)' }}
                                >
                                  替代: {rt}
                                </Link>
                              ))}
                            </div>
                          )}
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!canTrade}
                          title={!canTrade ? '访客演示模式或交易通道关闭，暂不开放实盘预检下单' : '进入委托抽屉预检卖出'}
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
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop dense table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full dense-table text-left">
                    <thead>
                      <tr>
                        <th>标的 / 账户</th>
                        <th>开仓日 / 期限</th>
                        <th className="text-right">股数 / 成本 → 现价</th>
                        <th className="text-right">未实现亏损</th>
                        <th className="text-right">预计节税</th>
                        <th>30天洗售风险 / 替代 ETF</th>
                        <th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {harvest.candidates.map((c) => (
                        <tr key={c.lot_id}>
                          <td>
                            <div className="flex items-center gap-2.5">
                              <TickerBadge symbol={c.symbol} size="sm" />
                              <div>
                                <Link
                                  to={`/research/${encodeURIComponent(c.symbol)}`}
                                  className="num text-[14px] font-bold tracking-tight hover:underline"
                                >
                                  {c.symbol}
                                </Link>
                                <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                  {formatAccountBrokerSubtitle(c.account_label, c.broker)}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td>
                            <div className="num text-[13px] mb-1 whitespace-nowrap">{c.open_date}</div>
                            <Badge tone={c.term === 'LONG' ? 'info' : 'warning'}>
                              {c.term === 'LONG' ? '长期 >1年' : `短期 ${c.holding_days}天`}
                            </Badge>
                          </td>
                          <td className="text-right num whitespace-nowrap">
                            <div className="font-semibold">{fmtQty(c.quantity, privacy)} 股</div>
                            <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {privacy ? '••••' : fmtPrice(c.unit_cost)} → {fmtPrice(c.current_price)}
                            </div>
                          </td>
                          <td className="text-right num whitespace-nowrap">
                            <div className="font-semibold" style={{ color: 'var(--market-down)' }}>
                              {fmtMoney(c.unrealized_loss, privacy)}
                            </div>
                            <div className="mt-1">
                              <DeltaPill value={c.loss_pct} text={fmtPct(c.loss_pct)} />
                            </div>
                          </td>
                          <td className="text-right num text-[14px] font-bold whitespace-nowrap" style={{ color: 'var(--status-success)' }}>
                            {fmtMoney(c.est_tax_savings, privacy)}
                          </td>
                          <td className="max-w-[280px]">
                            {c.wash_sale_risk ? (
                              <div className="inline-flex items-center gap-1 text-[12px] font-medium" style={{ color: 'var(--status-danger)' }}>
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                <span>{c.wash_sale_reason}</span>
                              </div>
                            ) : (
                              <Badge tone="success" dot>
                                安全可收割
                              </Badge>
                            )}
                            {c.replacement_tickers.length > 0 && (
                              <div className="mt-1.5 flex flex-wrap gap-1.5">
                                {c.replacement_tickers.map((rt) => (
                                  <Link
                                    key={rt}
                                    to={`/research/${encodeURIComponent(rt)}`}
                                    className="rounded-full px-2.5 py-0.5 text-[11px] mono hover:underline"
                                    style={{
                                      backgroundColor: 'var(--surface-subtle)',
                                      color: 'var(--accent)',
                                      boxShadow: 'inset 0 0 0 1px var(--border)',
                                    }}
                                  >
                                    替代: {rt}
                                  </Link>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="text-right whitespace-nowrap">
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={!canTrade}
                              title={!canTrade ? '访客演示模式或交易通道关闭，暂不开放实盘预检下单' : '进入委托抽屉预检卖出'}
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
              </>
            )}
          </Card>
        </div>
      )}

      {/* TAB 2: Multi-Broker Target Weight Rebalancer */}
      {tab === 'rebalance' && (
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
                {/* Allocation meter */}
                <div className="space-y-1.5">
                  <div
                    className="h-2 w-full rounded-full overflow-hidden flex"
                    style={{ backgroundColor: 'var(--surface-inset)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{
                        width: `${Math.min(100, Math.max(0, targetSum))}%`,
                        backgroundColor: targetSum > 100 ? 'var(--status-danger)' : 'var(--accent)',
                      }}
                    />
                  </div>
                  {targetSum > 100 && (
                    <div role="alert" className="text-[11.5px] font-medium" style={{ color: 'var(--status-danger)' }}>
                      目标权重合计 {targetSum.toFixed(1)}% 超过 100%，请调低部分标的后再生成计划。
                    </div>
                  )}
                  {targetSum > 95 && targetSum <= 100 && currentCashPct > 5 && (
                    <div
                      className="rounded-xl px-3 py-2 text-[11.5px] leading-snug"
                      style={{
                        backgroundColor: 'var(--status-warning-soft)',
                        color: 'var(--status-warning)',
                      }}
                    >
                      当前目标现金仅 {(100 - targetSum).toFixed(1)}%（低于现有现金仓位 {currentCashPct.toFixed(1)}%），将动用现金安全垫补仓。
                    </div>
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
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5"
                      style={{ color: 'var(--text-muted)' }}
                    />
                    <input
                      type="search"
                      value={rebalSearch}
                      onChange={(e) => setRebalSearch(e.target.value)}
                      placeholder={`筛选 ${positions.length} 只持仓标的…`}
                      aria-label="筛选再平衡持仓标的"
                      className="field h-9 pl-8 text-[12.5px]"
                    />
                  </div>
                )}

                <div className="max-h-[360px] overflow-y-auto space-y-2 pr-1">
                  {filteredRebalPositions.map((p) => {
                    const curAssetW = assetWeightPct(p, totalAssets);
                    const rawTgt = targetWeightTexts[p.symbol] ?? '';
                    const isBad = weightValidation.badSymbols.includes(p.symbol);
                    return (
                      <div
                        key={p.symbol}
                        className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: isBad
                            ? 'inset 0 0 0 1px var(--status-danger)'
                            : 'inset 0 0 0 1px var(--border)',
                        }}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <Link
                                to={`/research/${encodeURIComponent(p.symbol)}`}
                                className="num text-[14px] font-bold tracking-tight hover:underline"
                              >
                                {p.symbol}
                              </Link>
                              <span className="num text-[12px]" style={{ color: 'var(--text-muted)' }}>
                                {fmtPrice(p.last_price)}
                              </span>
                            </div>
                            <div className="text-[11.5px] num mt-0.5 truncate" style={{ color: 'var(--text-secondary)' }}>
                              占总资产 {curAssetW.toFixed(1)}%
                              {currentCashPct >= 0.5 && p.weight != null && (
                                <span style={{ color: 'var(--text-muted)' }}> · 持仓内 {p.weight.toFixed(1)}%</span>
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
                            className="num h-9 w-20 rounded-xl px-2.5 text-right text-[13.5px] font-semibold outline-none"
                            style={{
                              backgroundColor: 'var(--surface-inset)',
                              boxShadow: isBad
                                ? 'inset 0 0 0 1px var(--status-danger)'
                                : 'inset 0 0 0 1px var(--border)',
                            }}
                          />
                          <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                            %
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
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="hero-surface p-4">
                      <StatTile
                        label={rebalPlan.extra_cash > 0 ? '调仓后总资产（含新入金）' : '调仓基准总资产'}
                        value={fmtMoney(rebalPlan.projected_total, privacy)}
                        size="lg"
                      />
                    </div>
                    <div
                      className="rounded-2xl p-4"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <StatTile
                        label="拟买入 / 拟卖出"
                        value={`${fmtMoney(rebalPlan.total_buy_value, privacy)} / ${fmtMoney(rebalPlan.total_sell_value, privacy)}`}
                        size="md"
                      />
                    </div>
                    <div
                      className="rounded-2xl p-4"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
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
                                {a.note ? ` · ${a.note}` : ''}
                              </div>
                            </div>
                          </div>
                          {a.action !== 'HOLD' && (
                            <div className="text-right num shrink-0">
                              <div className="text-[14px] font-semibold">{fmtQty(a.suggested_shares)} 股</div>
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
                                      className="num text-[14px] font-bold tracking-tight hover:underline"
                                    >
                                      {a.symbol}
                                    </Link>
                                    <Badge tone="neutral">{a.whole_share_only ? '整股' : '碎股'}</Badge>
                                  </div>
                                  <div
                                    className="text-[11.5px] mt-0.5 truncate"
                                    style={{ color: 'var(--text-muted)' }}
                                    title={`${a.account_label}${a.note ? ` · ${a.note}` : ''}`}
                                  >
                                    {a.account_label}
                                    {a.note ? ` · ${a.note}` : ''}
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
      )}

      {/* TAB 3: Stress Test & Monte Carlo */}
      {tab === 'stress' && (
        <div className="space-y-4">
          {stressLoading ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
              </div>
              <Skeleton className="h-64" />
              <div className="text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                正在计算组合 Beta、VaR/CVaR 与 12 个月蒙特卡洛分位数…
              </div>
            </div>
          ) : stressError || !stress ? (
            <Card icon={<ShieldAlert className="h-4 w-4" />} title="压测与蒙特卡洛计算失败">
              <QueryErrorPanel
                title="无法加载组合压力测试数据"
                message={stressErrObj instanceof Error ? stressErrObj.message : '接口请求异常，请稍后重试'}
                onRetry={() => void refetchStress()}
              />
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
                <MetricTile
                  label="组合加权 Beta"
                  value={stress.portfolio_beta.toFixed(2)}
                  sub="相对标普 500 基准"
                  hero
                />
                <MetricTile
                  label="估算年化波动率"
                  value={`${stress.est_annual_vol_pct.toFixed(1)}%`}
                  sub="按行业 Beta 加权估算"
                />
                <MetricTile
                  label="月度 95% VaR"
                  value={`-${fmtMoney(stress.monthly_var_95, privacy)}`}
                  sub="95% 置信度单月在险价值"
                  tone="market-down"
                />
                <MetricTile
                  label="月度 95% CVaR"
                  value={`-${fmtMoney(stress.monthly_cvar_95, privacy)}`}
                  sub="极端 5% 尾部平均亏损"
                  tone="status-danger"
                />
                <MetricTile
                  label="前三大集中度 / HHI"
                  value={`${stress.top3_weight_pct.toFixed(1)}%`}
                  sub={`HHI ${Math.round(stress.concentration_hhi)}`}
                  tone={stress.top3_weight_pct > 55 ? 'status-warning' : 'neutral'}
                />
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-7">
                  <Card
                    icon={<ShieldAlert className="h-4 w-4" />}
                    title="极端历史危机压力测试"
                    subtitle="按 GICS 行业敏感度与个股 Beta 测算组合冲击与 Margin Call 预警（条形图比例尺 0% → -50%+）"
                  >
                    <div className="space-y-3">
                      {stress.scenarios.map((sc) => {
                        const shockWidth = Math.min(100, Math.max(6, Math.round(Math.abs(sc.portfolio_impact_pct) * 2)));
                        return (
                          <div
                            key={sc.id}
                            className="rounded-2xl p-4 space-y-2.5"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              boxShadow: 'inset 0 0 0 1px var(--border)',
                            }}
                          >
                            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[14.5px] font-semibold tracking-tight">{sc.name}</span>
                                  <Badge tone="neutral" className="num">
                                    大盘 {fmtPct(sc.market_shock_pct)}
                                  </Badge>
                                  {sc.margin_call_risk ? (
                                    <Badge tone="danger" dot>
                                      <ShieldAlert className="h-3 w-3" /> Margin Call 风险
                                    </Badge>
                                  ) : (
                                    <Badge tone="success" dot>
                                      保证金安全
                                    </Badge>
                                  )}
                                </div>
                                <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                                  {sc.description} · 最大拖累：{sc.worst_symbol || '—'} ({fmtPct(sc.worst_symbol_pct)})
                                </div>
                              </div>
                              <div className="sm:text-right num shrink-0">
                                <div className="text-[16px] font-bold tracking-tight" style={{ color: 'var(--market-down)' }}>
                                  {fmtPct(sc.portfolio_impact_pct)} ({fmtMoney(sc.impact_dollar, privacy)})
                                </div>
                                <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                                  冲击后净值 {fmtMoney(sc.projected_nav, privacy)}
                                </div>
                              </div>
                            </div>
                            <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
                              <div
                                className="h-full rounded-full"
                                style={{ width: `${shockWidth}%`, backgroundColor: 'var(--market-down)' }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                </div>

                <div className="lg:col-span-5">
                  <Card
                    icon={<Flame className="h-4 w-4" />}
                    title="12 个月蒙特卡洛分位预测带 (P10 – P90)"
                    subtitle="GBM 几何布朗运动 · 基于组合加权 Beta 与估算年化波动率"
                  >
                    <div className="space-y-3.5">
                      <div
                        className="rounded-2xl p-3"
                        style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <MonteCarloFanChart points={stress.monte_carlo} privacy={privacy} />
                      </div>
                      <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                        {stress.monte_carlo_note}
                      </p>
                      {stress.monte_carlo.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div
                            className="rounded-2xl p-3"
                            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                          >
                            <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                              悲观 P10 (12M)
                            </div>
                            <div className="num text-[16px] font-semibold mt-1 truncate" style={{ color: 'var(--market-down)' }}>
                              {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p10, privacy)}
                            </div>
                          </div>
                          <div
                            className="rounded-2xl p-3"
                            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                          >
                            <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                              中位 P50 (12M)
                            </div>
                            <div className="num text-[16px] font-semibold mt-1 truncate">
                              {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p50, privacy)}
                            </div>
                          </div>
                          <div
                            className="rounded-2xl p-3"
                            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                          >
                            <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                              乐观 P90 (12M)
                            </div>
                            <div className="num text-[16px] font-semibold mt-1 truncate" style={{ color: 'var(--market-up)' }}>
                              {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p90, privacy)}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </Card>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 4: Multi-Channel Real-Time Alerts */}
      {tab === 'alerts' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-5">
            <Card
              icon={<Bell className="h-4 w-4" />}
              title="新建风控 / 价格告警规则"
              subtitle="支持站内 SSE 实时弹窗、Telegram、Bark 与通用 Webhook"
            >
              {isDemo && (
                <div
                  className="mb-4 rounded-2xl px-3.5 py-2.5 text-[12.5px] leading-relaxed"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--text-secondary)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  访客演示模式为只读沙盒，仅展示示例规则，不开放创建/删除规则或外发 Webhook 推送。
                </div>
              )}
              <form onSubmit={(e) => void handleAddAlert(e)} className="space-y-3.5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      触发类型
                    </span>
                    <select
                      disabled={isDemo}
                      value={newKind}
                      onChange={(e) => {
                        const nextKind = e.target.value as AlertRuleKind;
                        setNewKind(nextKind);
                        const held = positions.find((p) => p.symbol.toUpperCase() === newSym.trim().toUpperCase());
                        setNewThreshold(defaultAlertThreshold(nextKind, held?.last_price));
                      }}
                      className="field disabled:opacity-50"
                    >
                      <option value="PRICE_ABOVE">股价上破 ≥ ($)</option>
                      <option value="PRICE_BELOW">股价下破 ≤ ($)</option>
                      <option value="DAY_CHG_ABOVE">日涨幅 ≥ (%)</option>
                      <option value="DAY_CHG_BELOW">日跌幅 ≥ (%)</option>
                      <option value="DRAWDOWN_EXCEEDS">组合日回撤 ≥ (%)</option>
                      <option value="MARGIN_BUFFER_BELOW">保证金缓冲 ≤ (%)</option>
                    </select>
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      标的代码
                    </span>
                    <input
                      type="text"
                      disabled={isDemo || newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW'}
                      value={newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW' ? 'PORTFOLIO' : newSym}
                      onChange={(e) => {
                        const up = e.target.value.toUpperCase();
                        setNewSym(up);
                        if (newKind === 'PRICE_ABOVE' || newKind === 'PRICE_BELOW') {
                          const held = positions.find((p) => p.symbol.toUpperCase() === up.trim());
                          if (held?.last_price) setNewThreshold(defaultAlertThreshold(newKind, held.last_price));
                        }
                      }}
                      className="field uppercase mono font-semibold disabled:opacity-50"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      阈值 ($ 或 %)
                    </span>
                    <input
                      type="number"
                      step="any"
                      disabled={isDemo}
                      value={newThreshold}
                      onChange={(e) => setNewThreshold(e.target.value)}
                      className="field num font-semibold disabled:opacity-50"
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      推送渠道
                    </span>
                    <select
                      disabled={isDemo}
                      value={newChannel}
                      onChange={(e) => setNewChannel(e.target.value as AlertChannel)}
                      className="field disabled:opacity-50"
                    >
                      <option value="in_app">站内 SSE 实时提醒</option>
                      <option value="telegram">Telegram Bot Webhook</option>
                      <option value="bark">Bark iOS 推送</option>
                      <option value="webhook">自定义 JSON Webhook</option>
                    </select>
                  </label>
                </div>

                {newChannel !== 'in_app' && (
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      Webhook 接收 URL (仅允许公网 https://)
                    </span>
                    <input
                      type="url"
                      required
                      disabled={isDemo}
                      placeholder="https://api.day.app/your-key/ 或公网 Webhook 地址"
                      value={newWebhook}
                      onChange={(e) => setNewWebhook(e.target.value)}
                      className="field disabled:opacity-50"
                    />
                  </label>
                )}

                <label className="block space-y-1.5">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    备注说明
                  </span>
                  <input
                    type="text"
                    disabled={isDemo}
                    placeholder="例如：跌破支撑位分批建仓"
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    className="field disabled:opacity-50"
                  />
                </label>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <Button type="submit" variant="primary" size="md" loading={alertBusy} disabled={isDemo}>
                    <Plus className="h-4 w-4" /> 添加规则
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    loading={alertBusy}
                    disabled={isDemo}
                    onClick={() => void handleEvalAlerts()}
                  >
                    <RefreshCw className="h-4 w-4" /> 立即评估一次
                  </Button>
                </div>
              </form>
            </Card>
          </div>

          <div className="lg:col-span-7 space-y-4">
            <Card
              icon={<ShieldAlert className="h-4 w-4" />}
              title="生效中的告警规则"
              subtitle="后台调度器每 30 秒（盘中）自动巡检并带冷却期防轰炸"
            >
              {alertsLoading ? (
                <div className="space-y-2.5">
                  <Skeleton className="h-14" />
                  <Skeleton className="h-14" />
                </div>
              ) : alertsError ? (
                <QueryErrorPanel
                  title="无法加载告警规则"
                  message={alertsErrObj instanceof Error ? alertsErrObj.message : '接口请求异常，暂无法确认告警配置'}
                  onRetry={() => void refetchAlerts()}
                />
              ) : !alertsData?.rules?.length ? (
                <EmptyState
                  icon={<Bell className="h-6 w-6" />}
                  title="尚未配置告警规则"
                  description="可在左侧添加价格、涨跌幅、回撤或保证金安全垫告警。"
                />
              ) : (
                <ul className="space-y-2.5">
                  {alertsData.rules.map((r) => (
                    <li
                      key={r.id}
                      className="rounded-2xl px-4 py-3 flex items-center justify-between gap-3"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {r.symbol ? (
                            <Link
                              to={`/research/${encodeURIComponent(r.symbol)}`}
                              className="num text-[14px] font-bold tracking-tight hover:underline"
                            >
                              {r.symbol}
                            </Link>
                          ) : (
                            <span className="num text-[14px] font-bold tracking-tight">PORTFOLIO</span>
                          )}
                          <Badge tone="accent">{ALERT_KIND_LABEL[r.kind] || r.kind}</Badge>
                          <span className="num text-[14px] font-semibold">{fmtAlertThreshold(r.kind, r.threshold)}</span>
                          <Badge tone="neutral">{ALERT_CHANNEL_LABEL[r.channel] || r.channel}</Badge>
                        </div>
                        {r.note && (
                          <div className="text-[12px] mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                            {r.note}
                          </div>
                        )}
                      </div>
                      {!isDemo && (
                        <IconButton
                          size="sm"
                          label="删除告警规则"
                          onClick={() => void handleDeleteAlert(r.id)}
                          style={{ color: 'var(--status-danger)' }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </IconButton>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="最近告警触发记录">
              {!alertsData?.events?.length ? (
                <div className="py-6 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                  暂无历史触发记录
                </div>
              ) : (
                <ul className="space-y-2">
                  {alertsData.events.slice(0, 12).map((ev) => (
                    <li
                      key={ev.id}
                      className="rounded-2xl px-3.5 py-2.5 flex items-start justify-between gap-3"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span
                          className="mt-1.5 h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: ev.error ? 'var(--status-danger)' : 'var(--status-success)' }}
                        />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium leading-snug">
                            {privacy ? maskMoneyInText(ev.message) : ev.message}
                          </div>
                          {ev.error && (
                            <div className="text-[12px] mt-0.5" style={{ color: 'var(--status-danger)' }}>
                              推送失败: {ev.error}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="num text-[12px] shrink-0" style={{ color: 'var(--text-muted)' }}>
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
                  <div className="space-y-3.5">
                    {briefing.ai_narrative && (
                      <div className="hero-surface p-4 text-[13.5px] leading-relaxed">
                        {privacy ? maskMoneyInText(briefing.ai_narrative) : briefing.ai_narrative}
                      </div>
                    )}
                    {briefing.sections.map((sec) => (
                      <div
                        key={sec.title}
                        className="rounded-2xl p-4 space-y-2"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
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
                    <div
                      role="status"
                      className="rounded-xl px-3 py-2 text-[12px] leading-snug"
                      style={{
                        backgroundColor: 'var(--status-warning-soft)',
                        color: 'var(--status-warning)',
                      }}
                    >
                      当前持仓仅 {fmtQty(optHeldPosition?.quantity ?? 0, privacy)} 股（需 {optContractsNum * 100} 股覆盖{' '}
                      {optContractsNum} 张 Covered Call），存在{' '}
                      {fmtQty(Math.max(0, optContractsNum * 100 - (optHeldPosition?.quantity ?? 0)), privacy)} 股未覆盖缺口。
                    </div>
                  )}
                  {optFormError && (
                    <div
                      role="alert"
                      className="rounded-xl px-3 py-2 text-[12px] font-medium"
                      style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
                    >
                      {optFormError}
                    </div>
                  )}
                  <Button size="md" variant="primary" block onClick={() => void runOptionCalc()}>
                    <Calculator className="h-4 w-4" /> 计算权利金与希腊字母
                  </Button>

                  {optResult && (
                    <div className="grid grid-cols-2 gap-2.5 pt-1">
                      <div
                        className="rounded-2xl p-3.5"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          总权利金 ({optResult.contracts} 张) / 年化
                        </div>
                        <div className="num text-[16px] font-bold mt-1" style={{ color: 'var(--status-success)' }}>
                          {fmtMoney(optResult.total_premium, privacy)} · {optResult.annualized_yield_pct.toFixed(1)}%
                        </div>
                        <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          每股 {fmtPrice(optResult.option_price)} · 周期 {optResult.period_return_pct.toFixed(2)}%
                        </div>
                      </div>
                      <div
                        className="rounded-2xl p-3.5"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          Delta (每股) / 指派概率
                        </div>
                        <div className="num text-[16px] font-bold mt-1">
                          Δ {optResult.delta.toFixed(2)} · {optResult.assignment_prob_pct.toFixed(1)}%
                        </div>
                        <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          Gamma {optResult.gamma.toFixed(4)} /股
                        </div>
                      </div>
                      <div
                        className="rounded-2xl p-3.5"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          {optResult.strategy === 'COVERED_CALL' ? '按现价下行保护位' : '行权净持仓成本'}
                        </div>
                        <div className="num text-[16px] font-bold mt-1">{fmtPrice(optResult.breakeven_price)}</div>
                        <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {optResult.strategy === 'COVERED_CALL'
                            ? optResult.cost_basis_breakeven != null
                              ? `按成本价真实保本: ${privacy ? '••••' : fmtPrice(optResult.cost_basis_breakeven)}`
                              : '现价 − 每股权利金'
                            : '行权价 − 每股权利金'}
                        </div>
                      </div>
                      <div
                        className="rounded-2xl p-3.5"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          卖方时间收益 Theta (日)
                        </div>
                        <div
                          className="num text-[16px] font-bold mt-1"
                          style={{ color: optResult.theta_per_day >= 0 ? 'var(--status-success)' : 'var(--status-danger)' }}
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
                      <div
                        className="rounded-2xl p-3.5"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          期权增量最大收益 ({optResult.contracts} 张)
                        </div>
                        <div className="num text-[15px] font-bold mt-1">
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
                      <div
                        className="rounded-2xl p-3.5"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          {optResult.strategy === 'COVERED_CALL' ? '对应现货名义市值' : '所需担保现金占用'}
                        </div>
                        <div className="num text-[15px] font-bold mt-1">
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

              <Card
                icon={<Share2 className="h-4 w-4" />}
                title="零金额脱敏业绩分享名片"
                subtitle="仅展示收益率、Alpha、最大回撤与权重比例，绝不泄露金额"
                action={
                  <SegmentedControl<CurveRange>
                    size="xs"
                    value={shareRange}
                    onChange={setShareRange}
                    options={[
                      { value: '1w', label: '1W' },
                      { value: '1m', label: '1M' },
                      { value: '6m', label: '6M' },
                      { value: 'ytd', label: 'YTD' },
                    ]}
                  />
                }
              >
                {shareCardLoading ? (
                  <Skeleton className="h-44" />
                ) : shareCardError ? (
                  <QueryErrorPanel
                    title="无法加载脱敏业绩名片"
                    message={shareCardErrObj instanceof Error ? shareCardErrObj.message : '接口请求异常'}
                    onRetry={() => void refetchShareCard()}
                  />
                ) : shareCard && (
                  <div className="space-y-3.5">
                    <div className="hero-surface p-5 space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="eyebrow" style={{ color: 'var(--accent)' }}>
                          VERIFIED · {shareCard.range.toUpperCase()}
                        </span>
                        <Badge tone="neutral">零金额脱敏</Badge>
                      </div>

                      <div>
                        <div className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                          TWR 区间收益率
                        </div>
                        <div
                          className="num text-[32px] sm:text-[36px] font-bold tracking-tight leading-none mt-1"
                          style={{ color: shareCard.twr_pct >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                        >
                          {fmtPct(shareCard.twr_pct)}
                        </div>
                      </div>

                      <div
                        className="grid grid-cols-3 gap-2 pt-3 text-[12px]"
                        style={{ borderTop: '1px solid var(--border)' }}
                      >
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>Alpha vs {shareCard.benchmark_symbol}</div>
                          <div
                            className="num font-semibold mt-0.5"
                            style={{ color: directionColor(shareCard.alpha_pct) }}
                          >
                            {shareCard.alpha_pct != null ? fmtPct(shareCard.alpha_pct) : '—'}
                          </div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>最大回撤</div>
                          <div className="num font-semibold mt-0.5" style={{ color: 'var(--market-down)' }}>
                            {fmtPct(shareCard.max_drawdown_pct)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div style={{ color: 'var(--text-muted)' }}>胜率 / 现金</div>
                          <div className="num font-semibold mt-0.5">
                            {shareCard.win_rate_pct.toFixed(0)}% · {shareCard.cash_ratio_pct.toFixed(0)}%
                          </div>
                        </div>
                      </div>

                      {shareCard.top_holdings.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {shareCard.top_holdings.slice(0, 5).map((h) => (
                            <span
                              key={h.name}
                              className="num inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium"
                              style={{
                                backgroundColor: 'var(--surface-subtle)',
                                boxShadow: 'inset 0 0 0 1px var(--border)',
                              }}
                            >
                              <strong>{h.name}</strong>
                              <span style={{ color: 'var(--text-secondary)' }}>{h.weight_pct.toFixed(1)}%</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <Button size="md" variant="secondary" block onClick={downloadShareCardSvg}>
                      <Share2 className="h-4 w-4" /> <Download className="h-4 w-4" /> 导出脱敏业绩名片 (SVG)
                    </Button>
                  </div>
                )}
              </Card>
            </div>
          </div>

          <Card
            icon={<Globe className="h-4 w-4" />}
            title="跨境多币种净值折算与 ±5% 汇率冲击"
            subtitle="面向跨境美元资产投资者的多币种购买力对照（按参考静态汇率折算）"
          >
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              {(briefing?.fx_exposure ?? []).map((fx) => (
                <div
                  key={fx.code}
                  className="rounded-2xl p-3.5 space-y-1.5 min-w-0"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[13px] font-bold tracking-tight">{fx.code}</span>
                    <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      ×{fx.rate_per_usd}
                    </span>
                  </div>
                  <div className="num text-[16px] xl:text-[17px] font-semibold tracking-tight whitespace-nowrap">
                    {privacy ? '••••' : `${fx.symbol}${fx.total_nav.toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
                  </div>
                  {fx.code !== 'USD' ? (
                    <div className="text-[11.5px] num whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                      ±5%汇兑: {privacy ? '••' : `${fx.symbol}${Math.round(fx.fx_shock_5pct_impact).toLocaleString()}`}
                    </div>
                  ) : (
                    <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                      基准记账本位币
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
};

const QueryErrorPanel: React.FC<{
  title: string;
  message: string;
  onRetry: () => void;
}> = ({ title, message, onRetry }) => (
  <div
    role="alert"
    className="flex flex-col items-center justify-center py-10 px-4 text-center rounded-2xl"
    style={{
      backgroundColor: 'var(--status-danger-soft)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-danger) 28%, transparent)',
    }}
  >
    <AlertTriangle className="h-7 w-7 mb-2.5" style={{ color: 'var(--status-danger)' }} />
    <div className="text-[14.5px] font-semibold" style={{ color: 'var(--text)' }}>
      {title}
    </div>
    <p className="mt-1 max-w-md text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
      {message}
    </p>
    <div className="mt-4">
      <Button size="sm" variant="secondary" onClick={onRetry}>
        <RefreshCw className="h-3.5 w-3.5" /> 重新加载
      </Button>
    </div>
  </div>
);

const MetricTile: React.FC<{
  label: string;
  value: string;
  sub?: string;
  hero?: boolean;
  tone?: 'neutral' | 'market-up' | 'market-down' | 'status-success' | 'status-warning' | 'status-danger';
}> = ({ label, value, sub, hero = false, tone = 'neutral' }) => {
  const colorMap: Record<string, string> = {
    neutral: 'var(--text)',
    'market-up': 'var(--market-up)',
    'market-down': 'var(--market-down)',
    'status-success': 'var(--status-success)',
    'status-warning': 'var(--status-warning)',
    'status-danger': 'var(--status-danger)',
  };
  return (
    <div className={`${hero ? 'hero-surface' : 'card-surface'} p-4`}>
      <StatTile label={label} value={value} hint={sub} valueColor={colorMap[tone]} size="lg" />
    </div>
  );
};

function buildNiceTicks(minVal: number, maxVal: number, count = 4): number[] {
  const rawStep = (maxVal - minVal) / Math.max(1, count - 1);
  if (!(rawStep > 0) || !Number.isFinite(rawStep)) return [minVal, maxVal];
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const start = Math.floor(minVal / step) * step;
  const end = Math.ceil(maxVal / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step * 0.01 && ticks.length < 7; v += step) {
    ticks.push(v);
  }
  return ticks.length >= 2 ? ticks : [minVal, maxVal];
}

const MonteCarloFanChart: React.FC<{
  points: Array<{ month: number; p10: number; p25: number; p50: number; p75: number; p90: number }>;
  privacy: boolean;
}> = ({ points, privacy }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (points.length < 2) return null;
  const W = 460;
  const H = 224;
  const padLeft = 58;
  const padRight = 56;
  const padTop = 26;
  const padBot = 26;
  const allVals = points.flatMap((p) => [p.p10, p.p90]);
  const rawMin = Math.min(...allVals) * 0.96;
  const rawMax = Math.max(...allVals) * 1.04;
  const yTicks = buildNiceTicks(rawMin, rawMax, 4);
  const minV = yTicks[0];
  const maxV = yTicks[yTicks.length - 1];
  const span = Math.max(1, maxV - minV);
  const maxMonth = Math.max(12, points[points.length - 1].month || 12);
  const xAt = (m: number) => padLeft + (m / maxMonth) * (W - padLeft - padRight);
  const yAt = (v: number) => H - padBot - ((v - minV) / span) * (H - padTop - padBot);

  const area = (upperKey: 'p90' | 'p75', lowerKey: 'p10' | 'p25') => {
    const top = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p[upperKey]).toFixed(1)}`).join(' ');
    const bot = [...points]
      .reverse()
      .map((p) => `${xAt(p.month).toFixed(1)},${yAt(p[lowerKey]).toFixed(1)}`)
      .join(' ');
    return `${top} ${bot}`;
  };
  const medianLine = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p.p50).toFixed(1)}`).join(' ');
  const upperLine = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p.p90).toFixed(1)}`).join(' ');
  const lowerLine = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p.p10).toFixed(1)}`).join(' ');
  const first = points[0];
  const last = points[points.length - 1];
  const lastX = xAt(last.month);
  const baseY = yAt(first.p50);
  const activePt = hoverIdx != null && points[hoverIdx] ? points[hoverIdx] : null;
  const plotW = W - padLeft - padRight;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3 rounded" style={{ backgroundColor: 'var(--market-up)' }} />
            乐观 P90
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3 rounded" style={{ backgroundColor: 'var(--accent)' }} />
            中位 P50
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3 rounded" style={{ backgroundColor: 'var(--market-down)' }} />
            悲观 P10
          </span>
        </div>
        {activePt ? (
          <span className="num" style={{ color: 'var(--text-secondary)' }}>
            M+{activePt.month}: P10 {fmtCompactMoney(activePt.p10, privacy)} · P50{' '}
            <strong style={{ color: 'var(--text)' }}>{fmtCompactMoney(activePt.p50, privacy)}</strong> · P90{' '}
            {fmtCompactMoney(activePt.p90, privacy)}
          </span>
        ) : (
          <span className="num">基准净值: {fmtCompactMoney(first.p50, privacy)}</span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-52 select-none"
        role="img"
        aria-label="12个月蒙特卡洛分位预测图"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {yTicks.map((val, idx) => {
          const y = yAt(val);
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={y}
                x2={W - padRight}
                y2={y}
                stroke="var(--border)"
                strokeDasharray="3 4"
              />
              <text
                x={padLeft - 6}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill="var(--text-muted)"
                className="num"
              >
                {fmtCompactMoney(val, privacy)}
              </text>
            </g>
          );
        })}
        {/* Current NAV horizontal reference baseline */}
        <line
          x1={padLeft}
          y1={baseY}
          x2={W - padRight}
          y2={baseY}
          stroke="var(--text-muted)"
          strokeWidth="1"
          strokeDasharray="2 3"
          opacity="0.55"
        />
        <polygon points={area('p90', 'p10')} fill="var(--accent)" opacity="0.11" />
        <polygon points={area('p75', 'p25')} fill="var(--accent)" opacity="0.24" />
        <polyline points={upperLine} fill="none" stroke="var(--market-up)" strokeWidth="1.4" strokeDasharray="3 3" opacity="0.85" />
        <polyline points={lowerLine} fill="none" stroke="var(--market-down)" strokeWidth="1.4" strokeDasharray="3 3" opacity="0.85" />
        <polyline points={medianLine} fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        {activePt && (
          <g>
            <line
              x1={xAt(activePt.month)}
              y1={padTop}
              x2={xAt(activePt.month)}
              y2={H - padBot}
              stroke="var(--text-muted)"
              strokeWidth="1"
              strokeDasharray="2 2"
              opacity="0.7"
            />
            <circle cx={xAt(activePt.month)} cy={yAt(activePt.p90)} r="3.6" fill="var(--market-up)" />
            <circle cx={xAt(activePt.month)} cy={yAt(activePt.p50)} r="4.2" fill="var(--accent)" />
            <circle cx={xAt(activePt.month)} cy={yAt(activePt.p10)} r="3.6" fill="var(--market-down)" />
          </g>
        )}
        <circle cx={lastX} cy={yAt(last.p90)} r="3.2" fill="var(--market-up)" />
        <circle cx={lastX} cy={yAt(last.p50)} r="3.6" fill="var(--accent)" />
        <circle cx={lastX} cy={yAt(last.p10)} r="3.2" fill="var(--market-down)" />
        <text x={lastX + 6} y={yAt(last.p90) + 3.5} fontSize="10" fontWeight="600" fill="var(--market-up)" className="num">
          P90
        </text>
        <text x={lastX + 6} y={yAt(last.p50) + 3.5} fontSize="10" fontWeight="600" fill="var(--accent)" className="num">
          P50
        </text>
        <text x={lastX + 6} y={yAt(last.p10) + 3.5} fontSize="10" fontWeight="600" fill="var(--market-down)" className="num">
          P10
        </text>
        <text x={padLeft} y={H - 6} fontSize="11" fill="var(--text-muted)">
          现在
        </text>
        <text x={xAt(maxMonth * 0.5)} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--text-muted)">
          +6M
        </text>
        <text x={lastX} y={H - 6} textAnchor="end" fontSize="11" fill="var(--text-muted)">
          +12M
        </text>
        {/* Interactive hit zones for each month */}
        {points.map((pt, idx) => {
          const stepW = plotW / Math.max(1, points.length - 1);
          const cx = xAt(pt.month);
          const rx = Math.max(padLeft, cx - stepW / 2);
          const rw = Math.min(W - padRight, cx + stepW / 2) - rx;
          return (
            <rect
              key={pt.month}
              x={rx}
              y={padTop}
              width={Math.max(4, rw)}
              height={H - padTop - padBot}
              fill="transparent"
              style={{ cursor: 'crosshair' }}
              onMouseEnter={() => setHoverIdx(idx)}
              onClick={() => setHoverIdx((cur) => (cur === idx ? null : idx))}
            />
          );
        })}
      </svg>
    </div>
  );
};
