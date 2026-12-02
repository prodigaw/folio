import type { AggregatedPosition, PortfolioSummary } from '../types/api';

export interface ScopePortfolioOptions {
  accountScope?: string;
  brokerFilter?: string;
}

export interface ScopedPortfolioView {
  isScoped: boolean;
  mv: number;
  cost: number;
  pricedCost: number;
  cash: number;
  total: number;
  dayChg: number;
  dayPct: number | null;
  unPl: number | null;
  unPct: number | null;
  annualDiv: number;
  monthlyDiv: number;
  yieldPct: number;
  top5: number;
  weightedBeta: number | null;
  count: number;
  pricedCount: number;
  positions: AggregatedPosition[];
  portfolio: PortfolioSummary;
}

export function computeWeightedBeta(positions: AggregatedPosition[]): number | null {
  let num = 0;
  let den = 0;
  for (const p of positions) {
    const beta = p.fund?.beta;
    const mv = p.market_value;
    if (
      typeof beta === 'number' &&
      Number.isFinite(beta) &&
      beta > 0 &&
      typeof mv === 'number' &&
      Number.isFinite(mv) &&
      mv > 0
    ) {
      num += beta * mv;
      den += mv;
    }
  }
  return den > 0 ? num / den : null;
}

/**
 * Slices a PortfolioSummary by accountScope (account_label / account_id) and/or brokerFilter,
 * deterministically recomputing lot shares, market value, cost basis, unrealized P&L, day change,
 * normalized weights, annual dividends, top-5 concentration, cash, and weighted beta.
 */
export function scopePortfolio(
  portfolio: PortfolioSummary | undefined,
  opts: ScopePortfolioOptions = {}
): ScopedPortfolioView | null {
  if (!portfolio) return null;

  const accountScope = (opts.accountScope || 'ALL').trim() || 'ALL';
  const brokerFilter = (opts.brokerFilter || 'ALL').trim() || 'ALL';
  const acctQuery = accountScope !== 'ALL' ? accountScope : '';
  const brokerQuery = brokerFilter !== 'ALL' ? brokerFilter.toLowerCase() : '';
  const isScoped = Boolean(acctQuery || brokerQuery);

  if (!isScoped) {
    const positions = portfolio.positions ?? [];
    const weightedBeta =
      typeof portfolio.portfolio_beta === 'number' && Number.isFinite(portfolio.portfolio_beta)
        ? portfolio.portfolio_beta
        : computeWeightedBeta(positions);
    return {
      isScoped: false,
      mv: portfolio.market_value ?? 0,
      cost: portfolio.cost_basis ?? 0,
      pricedCost: portfolio.priced_cost_basis ?? portfolio.cost_basis ?? 0,
      cash: portfolio.cash ?? 0,
      total: portfolio.total_assets ?? 0,
      dayChg: portfolio.day_change ?? 0,
      dayPct: portfolio.day_change_pct ?? null,
      unPl: portfolio.unrealized_pl ?? null,
      unPct: portfolio.unrealized_pct ?? null,
      annualDiv: portfolio.annual_dividend ?? 0,
      monthlyDiv: portfolio.monthly_dividend ?? (portfolio.annual_dividend ?? 0) / 12,
      yieldPct: portfolio.portfolio_yield ?? 0,
      top5: portfolio.top5_concentration ?? 0,
      weightedBeta,
      count: portfolio.count ?? positions.length,
      pricedCount: portfolio.priced_count ?? positions.filter((p) => p.market_value !== null).length,
      positions,
      portfolio,
    };
  }

  const accountBrokerMap = new Map<string, string>();
  for (const d of portfolio.account_details ?? []) {
    if (d.account_id) accountBrokerMap.set(d.account_id, d.broker || '');
    if (d.account_label) accountBrokerMap.set(d.account_label, d.broker || '');
  }

  const scopedDraft: AggregatedPosition[] = [];
  for (const p of portfolio.positions ?? []) {
    const matchingLots = (p.lots ?? []).filter((lot) => {
      if (acctQuery && lot.account !== acctQuery && lot.account_id !== acctQuery) {
        return false;
      }
      if (brokerQuery) {
        const resolvedBroker = (
          lot.broker ||
          accountBrokerMap.get(lot.account_id) ||
          accountBrokerMap.get(lot.account) ||
          ''
        ).toLowerCase();
        if (resolvedBroker !== brokerQuery) {
          return false;
        }
      }
      return true;
    });

    if (matchingLots.length === 0) continue;

    const qty = matchingLots.reduce((acc, l) => acc + l.quantity, 0);
    if (Math.abs(qty) <= 1e-9) continue;

    const cost = matchingLots.reduce((acc, l) => acc + l.cost_basis, 0);
    const avgCost = qty !== 0 ? cost / qty : p.avg_cost;
    const mv =
      p.last_price !== null && p.last_price !== undefined
        ? qty * p.last_price
        : matchingLots.every((l) => l.market_value !== null && l.market_value !== undefined)
          ? matchingLots.reduce((acc, l) => acc + (l.market_value ?? 0), 0)
          : null;
    const unPl = mv !== null ? mv - cost : null;
    const unPct = unPl !== null && cost > 0 ? (unPl / cost) * 100 : null;
    const ratio = p.quantity !== 0 ? qty / p.quantity : 0;
    const dayChg =
      p.last_price !== null && p.prev_close !== null && p.prev_close > 0
        ? qty * (p.last_price - p.prev_close)
        : p.day_change !== null
          ? p.day_change * ratio
          : null;
    const annualDiv = p.annual_dividend * ratio;

    const lotBrokers = Array.from(
      new Set(
        matchingLots
          .map((l) => l.broker || accountBrokerMap.get(l.account_id) || accountBrokerMap.get(l.account) || '')
          .filter(Boolean)
      )
    );
    const lotAccounts = Array.from(new Set(matchingLots.map((l) => l.account).filter(Boolean))).join(', ');

    const normalizedLots = matchingLots.map((l) => ({
      ...l,
      share_pct: qty !== 0 ? (l.quantity / qty) * 100 : 0,
    }));

    scopedDraft.push({
      ...p,
      account: lotAccounts || p.account,
      brokers: lotBrokers.length > 0 ? lotBrokers : p.brokers,
      quantity: qty,
      quantity_text: matchingLots.length === 1 ? matchingLots[0].quantity_text || String(qty) : String(qty),
      avg_cost: avgCost,
      cost_basis: cost,
      market_value: mv,
      unrealized_pl: unPl,
      unrealized_pct: unPct,
      day_change: dayChg,
      annual_dividend: annualDiv,
      lots: normalizedLots,
    });
  }

  const mvSum = scopedDraft.reduce((acc, p) => acc + (p.market_value ?? 0), 0);
  const costSum = scopedDraft.reduce((acc, p) => acc + p.cost_basis, 0);
  const pricedCostSum = scopedDraft.reduce((acc, p) => (p.market_value !== null ? acc + p.cost_basis : acc), 0);
  const pricedCount = scopedDraft.filter((p) => p.market_value !== null).length;

  const positions: AggregatedPosition[] = scopedDraft.map((p) => ({
    ...p,
    weight: mvSum > 0 && p.market_value !== null ? (p.market_value / mvSum) * 100 : 0,
  }));

  let cash = 0;
  const details = portfolio.account_details ?? [];
  if (details.length > 0) {
    const matchedDetails = details.filter((d) => {
      if (acctQuery && d.account_label !== acctQuery && d.account_id !== acctQuery) return false;
      if (brokerQuery && (d.broker || '').toLowerCase() !== brokerQuery) return false;
      return true;
    });
    if (matchedDetails.length > 0) {
      cash = matchedDetails.reduce((acc, d) => acc + (d.cash ?? 0), 0);
    } else if (acctQuery && !brokerQuery) {
      cash = portfolio.cash_detail?.by_account?.[acctQuery] ?? 0;
    }
  } else if (acctQuery && !brokerQuery) {
    cash = portfolio.cash_detail?.by_account?.[acctQuery] ?? 0;
  }

  const total = mvSum + cash;
  const dayChg = positions.reduce((acc, p) => acc + (p.day_change ?? 0), 0);
  const prevMv = mvSum - dayChg;
  const dayPct = prevMv > 0 ? (dayChg / prevMv) * 100 : null;
  const unPl = pricedCount > 0 ? mvSum - pricedCostSum : null;
  const unPct = unPl !== null && pricedCostSum > 0 ? (unPl / pricedCostSum) * 100 : null;
  const annualDiv = positions.reduce((acc, p) => acc + p.annual_dividend, 0);
  const monthlyDiv = annualDiv / 12;
  const yieldPct = mvSum > 0 ? (annualDiv / mvSum) * 100 : 0;

  const top5Mv = [...positions]
    .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0))
    .slice(0, 5)
    .reduce((acc, p) => acc + (p.market_value ?? 0), 0);
  const top5 = mvSum > 0 ? (top5Mv / mvSum) * 100 : 0;

  const weightedBeta = computeWeightedBeta(positions);

  const scopedSummary: PortfolioSummary = {
    ...portfolio,
    count: positions.length,
    priced_count: pricedCount,
    coverage_ratio: positions.length > 0 ? pricedCount / positions.length : 1,
    market_value: mvSum,
    cost_basis: costSum,
    priced_cost_basis: pricedCostSum,
    unrealized_pl: unPl,
    unrealized_pct: unPct,
    day_change: dayChg,
    day_change_pct: dayPct,
    cash,
    total_assets: total,
    annual_dividend: annualDiv,
    monthly_dividend: monthlyDiv,
    portfolio_yield: yieldPct,
    top5_concentration: top5,
    portfolio_beta: weightedBeta,
    positions,
  };

  return {
    isScoped: true,
    mv: mvSum,
    cost: costSum,
    pricedCost: pricedCostSum,
    cash,
    total,
    dayChg,
    dayPct,
    unPl,
    unPct,
    annualDiv,
    monthlyDiv,
    yieldPct,
    top5,
    weightedBeta,
    count: positions.length,
    pricedCount,
    positions,
    portfolio: scopedSummary,
  };
}
