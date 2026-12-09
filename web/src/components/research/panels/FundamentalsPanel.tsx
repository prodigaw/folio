import React, { useMemo, useState } from 'react';
import { ArrowUpRight, Calendar, ChevronDown, ChevronUp, Layers } from 'lucide-react';
import type { ResearchFinancialsResponse, SymbolDetailResponse } from '../../../types/api';
import { fmtCompactMoney, fmtPct, fmtPrice } from '../../../utils/format';
import { Badge, Card, DeltaPill, EmptyState, QueryErrorPanel, Skeleton } from '../../ui/Primitives';
import { fmtShareCount } from '../ResearchHeroHeader';

/* -------------------------------------------------------------------------- */
/*  Tab: 财报估值 (Equities) / ETF穿透 (ETFs)                                    */
/* -------------------------------------------------------------------------- */
export const FundamentalsPanel: React.FC<{
  symbol: string;
  isETF: boolean;
  overview?: SymbolDetailResponse;
  ovLoading: boolean;
  ovError?: boolean;
  ovErrObj?: unknown;
  onRetryOv?: () => void;
  finData?: ResearchFinancialsResponse;
  finLoading: boolean;
  finError?: boolean;
  finErrObj?: unknown;
  onRetryFin?: () => void;
  lastPx: number | null;
  heldSymSet: Set<string>;
  onSelectSymbol: (sym: string) => void;
}> = ({
  symbol,
  isETF,
  overview,
  ovLoading,
  ovError = false,
  ovErrObj,
  onRetryOv,
  finData,
  finLoading,
  finError = false,
  finErrObj,
  onRetryFin,
  lastPx,
  heldSymSet,
  onSelectSymbol,
}) => {
  const fund = overview?.fund;
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const expandHoldings = expandedSymbol === symbol;
  const toggleExpandHoldings = () => {
    setExpandedSymbol((prev) => (prev === symbol ? null : symbol));
  };

  const analystMetrics = useMemo(() => {
    const a = overview?.analyst;
    if (!a || !a.avg) return null;
    const upsidePct = lastPx && lastPx > 0 ? ((a.avg / lastPx) - 1) * 100 : null;
    const minP = Math.min(a.low || a.avg, lastPx || a.avg);
    const maxP = Math.max(a.high || a.avg, lastPx || a.avg);
    const span = maxP > minP ? maxP - minP : 1;
    const curPosPct = lastPx ? Math.max(0, Math.min(100, ((lastPx - minP) / span) * 100)) : null;
    const avgPosPct = Math.max(0, Math.min(100, ((a.avg - minP) / span) * 100));
    return { upsidePct, curPosPct, avgPosPct };
  }, [overview?.analyst, lastPx]);

  if (isETF) {
    const allHoldings = fund?.holdings ?? [];
    const visibleHoldings = expandHoldings ? allHoldings.slice(0, 30) : allHoldings.slice(0, 10);
    const maxHoldingPct = Math.max(0.01, ...visibleHoldings.map((item) => Math.max(0, item.pct)));
    const covPct =
      fund?.holdings_coverage_pct ??
      Math.min(100, allHoldings.reduce((acc, h) => acc + (h.pct > 0 ? h.pct : 0), 0));
    const sourceText =
      fund?.holdings_source === 'sec_nport'
        ? `SEC N-PORT${fund.holdings_as_of ? ` · 截至 ${fund.holdings_as_of}` : ''}`
        : fund?.holdings_source === 'moomoo'
          ? 'Moomoo 头部重仓'
          : '';
    const subtitleParts = [
      sourceText,
      allHoldings.length > 0 ? `覆盖 ${covPct.toFixed(1)}%（共 ${fund?.holdings_count ?? allHoldings.length} 项）` : '',
      '点击个股直达深度投研',
    ].filter(Boolean);

    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card
          title="ETF 底层重仓穿透 & 组合交叉持仓"
          subtitle={subtitleParts.join(' · ')}
          action={
            allHoldings.length > 10 ? (
              <button
                type="button"
                onClick={toggleExpandHoldings}
                className="press inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium cursor-pointer bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] text-[var(--accent)]"
                style={{
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                {expandHoldings ? (
                  <>
                    收起 <ChevronUp className="h-3.5 w-3.5" />
                  </>
                ) : (
                  <>
                    展开前 {Math.min(30, allHoldings.length)} 项 <ChevronDown className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            ) : undefined
          }
        >
          {ovError && !overview ? (
            <QueryErrorPanel title="ETF 穿透数据加载失败" error={ovErrObj} onRetry={onRetryOv} compact />
          ) : ovLoading ? (
            <Skeleton className="h-44" />
          ) : allHoldings.length === 0 ? (
            <EmptyState compact title="暂无 ETF 成分股穿透明细" />
          ) : (
            <div className="divide-y text-xs -mx-2">
              {visibleHoldings.map((h, idx) => {
                const cleanCode = h.code.replace(/^US\./i, '');
                const isBucket = cleanCode.includes(':') || (h.asset_class != null && h.asset_class !== '' && h.asset_class !== 'equity');
                const dispCode = isBucket ? cleanCode.replace(/^[A-Z]+:/, '') : cleanCode;
                const isDirectHeld = !isBucket && heldSymSet.has(cleanCode.toUpperCase());
                const barWidth = Math.min(100, (Math.max(0, h.pct) / maxHoldingPct) * 100);
                if (isBucket) {
                  return (
                    <div
                      key={h.code}
                      className="w-full min-h-[42px] flex items-center justify-between gap-3 px-2.5 py-2 text-left"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="num inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                          style={{ backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }}
                        >
                          {idx + 1}
                        </span>
                        <span className="num font-bold text-[13px] shrink-0">{dispCode}</span>
                        <span className="truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
                          {h.name}
                        </span>
                        <Badge tone="success">固收/非股</Badge>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <div
                          className="hidden sm:block w-20 h-1.5 rounded-full overflow-hidden"
                          style={{ backgroundColor: 'var(--surface-inset)' }}
                        >
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${barWidth}%`, backgroundColor: 'var(--status-success)' }}
                          />
                        </div>
                        <span className="num font-semibold text-[13px] w-14 text-right">{h.pct.toFixed(2)}%</span>
                      </div>
                    </div>
                  );
                }
                return (
                  <button
                    key={h.code}
                    type="button"
                    onClick={() => onSelectSymbol(cleanCode)}
                    className="press row-hover w-full min-h-[42px] flex items-center justify-between gap-3 px-2.5 py-2 cursor-pointer text-left"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="num inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                        style={{ backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }}
                      >
                        {idx + 1}
                      </span>
                      <span className="num font-bold text-[13px] shrink-0">{cleanCode}</span>
                      <span className="truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {h.name}
                      </span>
                      {isDirectHeld && <Badge tone="info">已直持</Badge>}
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <div
                        className="hidden sm:block w-20 h-1.5 rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${barWidth}%`, backgroundColor: 'var(--accent)' }}
                        />
                      </div>
                      <span className="num font-semibold text-[13px] w-14 text-right">{h.pct.toFixed(2)}%</span>
                      <ArrowUpRight className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        <Card title="晨星风格箱 (Style Box) & GICS 行业分布">
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x border-b pb-3.5">
              <div className="py-2 sm:py-0 sm:pr-3">
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  投资风格
                </div>
                <div className="text-[15px] font-semibold tracking-tight mt-1">
                  {fund?.style_size && fund?.style_tone
                    ? `${fund.style_size} · ${fund.style_tone}`
                    : fund?.style || '—'}
                </div>
              </div>
              <div className="py-2 sm:py-0 sm:px-3" style={{ borderColor: 'var(--border)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  基金规模 (AUM)
                </div>
                <div className="num text-[15px] font-semibold tracking-tight mt-1">
                  {fund?.aum != null && Number.isFinite(Number(fund.aum)) && Number(fund.aum) > 0
                    ? fmtCompactMoney(Number(fund.aum), false)
                    : '—'}
                </div>
              </div>
              <div className="py-2 sm:py-0 sm:pl-3" style={{ borderColor: 'var(--border)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  折溢价率 / Beta
                </div>
                <div className="num text-[15px] font-semibold tracking-tight mt-1">
                  {fund?.premium != null && Number.isFinite(Number(fund.premium))
                    ? fmtPct(Number(fund.premium))
                    : '—'}{' '}
                  /{' '}
                  {fund?.beta != null && Number.isFinite(Number(fund.beta))
                    ? Number(fund.beta).toFixed(2)
                    : '—'}
                </div>
              </div>
            </div>

            {(() => {
              const distMap = fund?.etf_dist ?? {};
              const rows = (distMap.SECTORS ?? Object.values(distMap)[0] ?? []).slice(0, 7);
              if (rows.length === 0) return null;
              const maxSecPct = Math.max(0.01, ...rows.map((sec) => Math.max(0, sec.pct)));
              return (
                <div className="space-y-2.5 pt-1">
                  <div className="font-semibold text-[13px] flex items-center gap-1.5">
                    <Layers className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 行业配置权重
                  </div>
                  {rows.map((sec) => (
                    <div key={sec.name} className="flex items-center gap-3 text-xs">
                      <span className="w-32 sm:w-40 truncate" style={{ color: 'var(--text-secondary)' }}>
                        {sec.name}
                      </span>
                      <div
                        className="flex-1 h-2 rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.min(100, (Math.max(0, sec.pct) / maxSecPct) * 100)}%`,
                            backgroundColor: 'var(--accent)',
                          }}
                        />
                      </div>
                      <span className="num w-12 text-right font-semibold">{sec.pct.toFixed(1)}%</span>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Row 1: Analyst Ratings & Valuation / Short Interest */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card title="华尔街分析师评级与目标价空间">
          {ovError && !overview ? (
            <QueryErrorPanel title="分析师评级加载失败" error={ovErrObj} onRetry={onRetryOv} compact />
          ) : ovLoading ? (
            <Skeleton className="h-44" />
          ) : !overview?.analyst ? (
            <EmptyState compact title="当前标的暂无一致目标价" />
          ) : (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    一致目标均价
                  </div>
                  <div className="flex items-center gap-2.5 mt-1 flex-wrap">
                    <span className="num text-[28px] sm:text-[32px] font-bold tracking-tight leading-none">
                      {fmtPrice(overview.analyst.avg)}
                    </span>
                    {analystMetrics?.upsidePct !== null && analystMetrics?.upsidePct !== undefined && (
                      <DeltaPill
                        value={analystMetrics.upsidePct}
                        text={`潜在空间 ${fmtPct(analystMetrics.upsidePct)}`}
                        className="px-2.5 py-1 text-xs"
                      />
                    )}
                  </div>
                </div>
                <div
                  className="rounded-2xl px-3.5 py-2 text-right num"
                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                >
                  <div className="text-xs">
                    综合评分{' '}
                    <strong className="text-[14px]" style={{ color: 'var(--accent)' }}>
                      {overview.analyst.rating ? overview.analyst.rating.toFixed(2) : '—'}
                    </strong>{' '}
                    / 5.0
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    覆盖 {overview.analyst.total} 位分析师 {overview.analyst.date ? `· ${overview.analyst.date}` : ''}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl p-3.5 space-y-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="flex justify-between num text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>最低 {fmtPrice(overview.analyst.low)}</span>
                  <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                    均价 {fmtPrice(overview.analyst.avg)}
                  </span>
                  <span style={{ color: 'var(--text-secondary)' }}>最高 {fmtPrice(overview.analyst.high)}</span>
                </div>
                <div className="h-2 rounded-full relative" style={{ backgroundColor: 'var(--surface-inset)' }}>
                  {analystMetrics && (
                    <div
                      className="absolute top-0 bottom-0 w-1.5 rounded-full"
                      style={{ left: `calc(${analystMetrics.avgPosPct}% - 3px)`, backgroundColor: 'var(--accent)' }}
                      title={`目标均价 ${fmtPrice(overview.analyst.avg)}`}
                    />
                  )}
                  {analystMetrics?.curPosPct !== null && analystMetrics?.curPosPct !== undefined && (
                    <div
                      className="absolute top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full shadow-sm"
                      style={{
                        left: `calc(${analystMetrics.curPosPct}% - 7px)`,
                        backgroundColor: 'var(--text)',
                        border: '2px solid var(--surface-raised)',
                      }}
                      title={`当前价 ${fmtPrice(lastPx)}`}
                    />
                  )}
                </div>
              </div>

              {(() => {
                const a = overview.analyst;
                const ratingSum = (a.strong_buy || 0) + (a.buy || 0) + (a.hold || 0) + (a.sell || 0);
                const isPct = ratingSum >= 95 && (a.total || 0) < 95;
                const suf = isPct ? '%' : '';
                return (
                  <div className="space-y-2">
                    {ratingSum > 0 && (
                      <div className="h-2 rounded-full overflow-hidden flex gap-0.5" style={{ backgroundColor: 'var(--surface-inset)' }}>
                        {(a.strong_buy || 0) + (a.buy || 0) > 0 && (
                          <div
                            className="h-full"
                            style={{
                              width: `${(((a.strong_buy || 0) + (a.buy || 0)) / ratingSum) * 100}%`,
                              backgroundColor: 'var(--market-up)',
                            }}
                          />
                        )}
                        {(a.hold || 0) > 0 && (
                          <div
                            className="h-full"
                            style={{
                              width: `${((a.hold || 0) / ratingSum) * 100}%`,
                              backgroundColor: 'var(--text-muted)',
                            }}
                          />
                        )}
                        {(a.sell || 0) > 0 && (
                          <div
                            className="h-full"
                            style={{
                              width: `${((a.sell || 0) / ratingSum) * 100}%`,
                              backgroundColor: 'var(--market-down)',
                            }}
                          />
                        )}
                      </div>
                    )}
                    <div className="grid grid-cols-4 divide-x text-center num text-xs border-t pt-2">
                      <div className="px-2 py-1">
                        <div className="font-medium" style={{ color: 'var(--market-up)' }}>
                          强买
                        </div>
                        <div className="text-[16px] font-bold mt-0.5" style={{ color: 'var(--market-up)' }}>
                          {a.strong_buy}
                          {suf}
                        </div>
                      </div>
                      <div className="px-2 py-1" style={{ borderColor: 'var(--border)' }}>
                        <div className="font-medium" style={{ color: 'var(--market-up)' }}>
                          买入
                        </div>
                        <div className="text-[16px] font-bold mt-0.5">
                          {a.buy}
                          {suf}
                        </div>
                      </div>
                      <div className="px-2 py-1" style={{ borderColor: 'var(--border)' }}>
                        <div className="font-medium" style={{ color: 'var(--text-muted)' }}>
                          持有
                        </div>
                        <div className="text-[16px] font-bold mt-0.5">
                          {a.hold}
                          {suf}
                        </div>
                      </div>
                      <div className="px-2 py-1" style={{ borderColor: 'var(--border)' }}>
                        <div className="font-medium" style={{ color: 'var(--market-down)' }}>
                          卖出
                        </div>
                        <div className="text-[16px] font-bold mt-0.5" style={{ color: 'var(--market-down)' }}>
                          {a.sell}
                          {suf}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </Card>

        <Card title="核心基本面、估值板块分位与做空详情">
          {ovError && !overview ? (
            <QueryErrorPanel title="基本面估值加载失败" error={ovErrObj} onRetry={onRetryOv} compact />
          ) : ovLoading ? (
            <Skeleton className="h-44" />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 text-xs">
              <div className="pb-3.5 sm:pr-4 space-y-1.5" style={{ borderBottom: '1px solid var(--border)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  PE (TTM) / 历史分位
                </div>
                <div className="num text-[17px] font-semibold tracking-tight">
                  {overview?.valuation
                    ? `${overview.valuation.current.toFixed(1)}x (${overview.valuation.percentile.toFixed(0)}%分位)`
                    : fund?.pe
                    ? `${Number(fund.pe).toFixed(1)}x`
                    : '—'}
                </div>
                {overview?.valuation && (
                  <>
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(4, Math.min(100, overview.valuation.percentile))}%`,
                          backgroundColor: 'var(--accent)',
                        }}
                      />
                    </div>
                    <div className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                      均值 {overview.valuation.avg.toFixed(1)} · 中位 {overview.valuation.median.toFixed(1)}
                      {overview.valuation.total > 0 ? ` · 排名 #${overview.valuation.ranking}/${overview.valuation.total}` : ''}
                    </div>
                  </>
                )}
              </div>

              <div className="py-3.5 sm:pt-0 sm:pl-4 space-y-1 border-b sm:border-l">
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {overview?.valuation?.plate_name ? `${overview.valuation.plate_name}对标` : 'PB / EPS (TTM)'}
                </div>
                <div className="num text-[17px] font-semibold tracking-tight">
                  {overview?.valuation?.plate_avg
                    ? `板块均值 ${overview.valuation.plate_avg.toFixed(1)}x`
                    : `${fund?.pb ? `${Number(fund.pb).toFixed(2)}x` : '—'} / ${fund?.eps ? fmtPrice(Number(fund.eps)) : '—'}`}
                </div>
                {overview?.valuation?.plate_ranking ? (
                  <div className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    板块内估值排名 #{overview.valuation.plate_ranking}
                  </div>
                ) : null}
              </div>

              <div className="py-3.5 sm:pb-0 sm:pr-4 space-y-1 border-b sm:border-b-0" style={{ borderColor: 'var(--border)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  Beta / ROE / 毛利率
                </div>
                <div className="num text-[17px] font-semibold tracking-tight">
                  {fund?.beta != null && Number.isFinite(Number(fund.beta)) ? Number(fund.beta).toFixed(2) : '—'} /{' '}
                  {fund?.roe != null && Number.isFinite(Number(fund.roe)) ? `${Number(fund.roe).toFixed(1)}%` : '—'} /{' '}
                  {fund?.gross_margin != null && Number.isFinite(Number(fund.gross_margin))
                    ? `${Number(fund.gross_margin).toFixed(1)}%`
                    : '—'}
                </div>
              </div>

              <div className="pt-3.5 sm:pl-4 space-y-1 sm:border-l" style={{ borderColor: 'var(--border)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  做空比例 / 股数 / 回补
                </div>
                <div className="num text-[17px] font-semibold tracking-tight">
                  {overview?.short ? `${overview.short.pct.toFixed(2)}% (${overview.short.days}天)` : '—'}
                </div>
                {overview?.short?.shares ? (
                  <div className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    做空 {fmtShareCount(overview.short.shares)} 股 {overview.short.date ? `· ${overview.short.date}` : ''}
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Row 2: Quarterly Financial Statements */}
      {(() => {
        const allStmts = finData?.statements ?? [];
        const tableStmts = allStmts.slice(0, 8);
        const anyFcfFallback = tableStmts.some((s) => s.operating_profit == null && s.fcf != null);
        const allFcfFallback =
          tableStmts.length > 0 && tableStmts.every((s) => s.operating_profit == null && s.fcf != null);
        const opColLabel = allFcfFallback
          ? '自由现金流 (FCF)'
          : anyFcfFallback
            ? '营业利润 / 自由现金流 (FCF)'
            : '营业利润';

        return (
      <Card title={`${symbol} 季度核心财务报表趋势 (营收 / ${opColLabel} / 净利润 / 毛利率)`}>
        {finError && !finData ? (
          <QueryErrorPanel title="季度财务报表加载失败" error={finErrObj} onRetry={onRetryFin} compact />
        ) : finLoading ? (
          <Skeleton className="h-48" />
        ) : !finData || allStmts.length === 0 ? (
          <EmptyState compact title="暂无季度财务报表数据" />
        ) : (
          <div className="space-y-4 text-xs">
            {(() => {
              const stmts = allStmts.slice(0, 6);
              const maxRev = Math.max(1, ...stmts.map((s) => Math.abs(s.revenue || 0)));
              return (
                <div
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 rounded-[var(--radius-card)] overflow-hidden"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  {stmts.slice(0, 4).map((st, idx) => {
                    const isFcfFallback = st.operating_profit == null && st.fcf != null;
                    const opVal = st.operating_profit ?? st.fcf ?? null;
                    const opLabel = isFcfFallback ? '自由现金流 (FCF)' : '营业利润';
                    const opLoss = opVal !== null && opVal < 0;
                    const netLoss = st.net_income < 0;
                    const revW = Math.min(100, (Math.abs(st.revenue) / maxRev) * 100);
                    const opW = opVal !== null ? Math.min(100, (Math.abs(opVal) / maxRev) * 100) : 0;
                    const netW = Math.min(100, (Math.abs(st.net_income) / maxRev) * 100);
                    return (
                      <div
                        key={st.period}
                        className={`p-3.5 space-y-2.5 ${
                          idx >= 2
                            ? 'border-t lg:border-t-0'
                            : idx === 1
                            ? 'border-t sm:border-t-0'
                            : ''
                        } ${idx % 2 === 1 ? 'sm:border-l' : idx > 0 ? 'lg:border-l' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-bold">{st.period}</span>
                          <Badge tone="accent">毛利 {st.gross_margin.toFixed(1)}%</Badge>
                        </div>
                        <div className="space-y-2 text-xs num">
                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-muted)' }}>营收</span>
                              <span className="font-semibold">{fmtCompactMoney(st.revenue, false)}</span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
                              <div className="h-full rounded-full" style={{ width: `${revW}%`, backgroundColor: 'var(--accent)' }} />
                            </div>
                          </div>
                          <div className="space-y-1">
                            <div className="flex justify-between gap-2">
                              <span className="truncate" style={{ color: 'var(--text-muted)' }}>{opLabel}</span>
                              <span
                                className="font-semibold shrink-0"
                                style={opLoss ? { color: 'var(--market-down)' } : undefined}
                              >
                                {opVal !== null ? fmtCompactMoney(opVal, false) : '—'}
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${opW}%`,
                                  backgroundColor: opLoss ? 'var(--market-down)' : 'var(--status-info)',
                                }}
                              />
                            </div>
                          </div>
                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-muted)' }}>净利润</span>
                              <span
                                className="font-semibold"
                                style={netLoss ? { color: 'var(--market-down)' } : undefined}
                              >
                                {fmtCompactMoney(st.net_income, false)}
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${netW}%`,
                                  backgroundColor: netLoss ? 'var(--market-down)' : 'var(--chart-3, var(--accent))',
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            <div
              className="isolate overflow-x-auto rounded-2xl"
              style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <table className="w-full dense-table text-left">
                <thead>
                  <tr>
                    <th className="sticky-col-first">报告期</th>
                    <th className="text-right">营业总收入</th>
                    <th className="text-right">营收同比</th>
                    <th className="text-right">毛利率</th>
                    <th className="text-right">{opColLabel}</th>
                    <th className="text-right">净利润</th>
                    <th className="text-right">净利率</th>
                  </tr>
                </thead>
                <tbody>
                  {tableStmts.map((st, i) => {
                    const netMargin = st.revenue > 0 ? (st.net_income / st.revenue) * 100 : null;
                    const isFcfFallback = st.operating_profit == null && st.fcf != null;
                    const opVal = st.operating_profit ?? st.fcf ?? null;
                    const opLoss = opVal !== null && opVal < 0;
                    const netLoss = st.net_income < 0;
                    return (
                      <tr key={st.period || i}>
                        <td className="font-semibold whitespace-nowrap sticky-col-first">
                          {st.period}
                        </td>
                        <td className="num text-right whitespace-nowrap">{fmtCompactMoney(st.revenue, false)}</td>
                        <td className="num text-right whitespace-nowrap">
                          {st.revenue_yoy != null && Number.isFinite(st.revenue_yoy) ? (
                            <DeltaPill value={st.revenue_yoy} text={fmtPct(st.revenue_yoy)} pill={false} />
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="num text-right whitespace-nowrap">{st.gross_margin.toFixed(1)}%</td>
                        <td
                          className="num text-right whitespace-nowrap"
                          style={opLoss ? { color: 'var(--market-down)' } : undefined}
                        >
                          {opVal !== null ? (
                            <>
                              {fmtCompactMoney(opVal, false)}
                              {isFcfFallback && !allFcfFallback && (
                                <span className="ml-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                  FCF
                                </span>
                              )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td
                          className="num text-right font-semibold whitespace-nowrap"
                          style={netLoss ? { color: 'var(--market-down)' } : undefined}
                        >
                          {fmtCompactMoney(st.net_income, false)}
                        </td>
                        <td
                          className="num text-right whitespace-nowrap"
                          style={netMargin !== null && netMargin < 0 ? { color: 'var(--market-down)' } : undefined}
                        >
                          {netMargin !== null ? `${netMargin.toFixed(1)}%` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>
        );
      })()}

      {/* Row 3: Forward EPS Estimates, Revenue Breakdown & Historical Surprise */}
      <Card title="未来 4 季 EPS 一致预期、历史超预期追踪 & 营收构成">
        {finError && !finData ? (
          <QueryErrorPanel title="财报预期数据加载失败" error={finErrObj} onRetry={onRetryFin} compact />
        ) : finLoading ? (
          <Skeleton className="h-48" />
        ) : !finData ||
          ((finData.estimates?.future ?? []).length === 0 &&
            (finData.revenue_breakdown ?? []).length === 0 &&
            (finData.estimates?.historical ?? []).length === 0) ? (
          <EmptyState compact title="暂无财报预期数据" />
        ) : (
          <div className="space-y-5 text-xs">
            {(finData.estimates?.future ?? []).length > 0 && (
              <div className="space-y-2.5">
                <div className="font-semibold text-[13px] flex items-center gap-1.5">
                  <Calendar className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 华尔街未来季度一致预期 (Forward Estimates)
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-4 border-b pb-4">
                  {(finData.estimates?.future ?? []).slice(0, 4).map((fe, idx) => {
                    const impliedFwdPe = lastPx && fe.eps_est > 0 ? lastPx / (fe.eps_est * 4) : null;
                    return (
                      <div
                        key={idx}
                        className={`py-2.5 lg:py-0 space-y-1 ${
                          idx >= 2 ? 'border-t lg:border-t-0' : ''
                        } ${
                          idx % 2 === 1 ? 'border-l pl-3.5 lg:px-4' : idx > 0 ? 'pr-3.5 lg:border-l lg:px-4' : 'pr-3.5 lg:pr-4'
                        } last:lg:pr-0`}
                      >
                        <div className="flex items-center justify-between gap-1 text-xs">
                          <span className="font-bold">{fe.period}</span>
                          <span className="num" style={{ color: 'var(--text-muted)' }}>
                            {fe.date}
                          </span>
                        </div>
                        <div className="num text-[20px] font-bold tracking-tight" style={{ color: 'var(--accent)' }}>
                          EPS {fmtPrice(fe.eps_est)}
                        </div>
                        {impliedFwdPe && (
                          <div className="num text-xs" style={{ color: 'var(--text-muted)' }}>
                            年化隐含 PE {impliedFwdPe.toFixed(1)}x
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {(finData.revenue_breakdown ?? []).length > 0 && (
              <div className="space-y-2.5 pt-1">
                <div className="font-semibold text-[13px]">主营业务与地区营收构成</div>
                <div className="space-y-2.5">
                  {(finData.revenue_breakdown ?? []).map((rb) => (
                    <div key={rb.name} className="space-y-1 sm:space-y-0 sm:flex sm:items-center sm:gap-3">
                      <div className="flex items-center justify-between sm:w-48 shrink-0">
                        <span className="truncate font-medium" style={{ color: 'var(--text-secondary)' }}>
                          {rb.name}
                        </span>
                        <span className="num sm:hidden font-semibold">
                          {rb.amount && rb.amount > 0
                            ? `${fmtCompactMoney(rb.amount, false)} (${rb.value.toFixed(1)}%)`
                            : rb.yoy
                            ? `${rb.value.toFixed(1)}% (${fmtPct(rb.yoy)})`
                            : `${rb.value.toFixed(1)}%`}
                        </span>
                      </div>
                      <div
                        className="flex-1 h-2 rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, rb.value)}%`, backgroundColor: 'var(--accent)' }}
                        />
                      </div>
                      <span className="hidden sm:inline num w-36 text-right font-medium shrink-0">
                        {rb.amount && rb.amount > 0
                          ? `${fmtCompactMoney(rb.amount, false)} (${rb.value.toFixed(1)}%)`
                          : rb.yoy
                          ? `${rb.value.toFixed(1)}% (${fmtPct(rb.yoy)})`
                          : `${rb.value.toFixed(1)}%`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(finData.estimates?.historical ?? []).length > 0 && (
              <div
                className="isolate overflow-x-auto rounded-2xl"
                style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <table className="w-full dense-table text-left">
                  <thead>
                    <tr>
                      <th className="sticky-col-first">历史季度</th>
                      <th>覆盖规模 / 日期</th>
                      <th className="text-right">一致预期 EPS</th>
                      <th className="text-right">实际公布 EPS</th>
                      <th className="text-right">超预期幅度 (Surprise)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(finData.estimates?.historical ?? []).map((e, i) => (
                      <tr key={i}>
                        <td className="font-semibold whitespace-nowrap sticky-col-first">
                          {e.period}
                        </td>
                        <td className="num whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                          {e.date || '—'}
                        </td>
                        <td className="num text-right whitespace-nowrap">{fmtPrice(e.eps_est)}</td>
                        <td className="num text-right font-semibold whitespace-nowrap">{fmtPrice(e.eps_act)}</td>
                        <td className="num text-right whitespace-nowrap">
                          <DeltaPill value={e.surprise} text={fmtPct(e.surprise)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Row 4: Deep Financial Health Ratios */}
      {(() => {
        if (!finData?.ratios) return null;
        const ratioItems = [
          { label: '毛利率 (TTM)', val: finData.ratios.gross_margin ?? fund?.gross_margin, suffix: '%' },
          { label: '营业利润率', val: finData.ratios.operating_margin, suffix: '%' },
          { label: '净利率 (TTM)', val: finData.ratios.net_margin, suffix: '%' },
          { label: '净资产收益率 ROE', val: finData.ratios.roe ?? fund?.roe, suffix: '%' },
          { label: '总资产收益率 ROA', val: finData.ratios.roa, suffix: '%' },
          { label: '流动比率', val: finData.ratios.current_ratio ?? fund?.current_ratio, suffix: 'x' },
          { label: '速动比率', val: finData.ratios.quick_ratio, suffix: 'x' },
          { label: '负债权益比 D/E', val: finData.ratios.debt_to_equity, suffix: '%' },
          { label: 'EPS 同比增速', val: finData.ratios.eps_growth_ttm, suffix: '%' },
          { label: '股息率 (TTM)', val: finData.ratios.divy ?? fund?.divy, suffix: '%' },
        ].filter((item) => item.val !== undefined && item.val !== null && Number.isFinite(Number(item.val)) && Number(item.val) !== 0);
        if (ratioItems.length === 0) return null;
        return (
        <Card title="深度财务健康度与增长指标 (Schwab / 财报比率)">
          <div
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 rounded-[var(--radius-card)] overflow-hidden text-xs"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            {ratioItems.map((item, idx) => (
                <div
                  key={item.label}
                  className={`p-3.5 ${
                    idx >= 5
                      ? 'border-t'
                      : idx >= 3
                      ? 'border-t lg:border-t-0'
                      : idx === 2
                      ? 'border-t sm:border-t-0'
                      : ''
                  } ${idx % 2 === 1 ? 'border-l' : ''} ${
                    idx % 3 === 0 ? 'sm:border-l-0' : 'sm:border-l'
                  } ${idx % 5 === 0 ? 'lg:border-l-0' : 'lg:border-l'}`}
                >
                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    {item.label}
                  </div>
                  <div className="num font-semibold tracking-tight text-[17px] mt-1">
                    {`${Number(item.val).toFixed(2)}${item.suffix}`}
                  </div>
                </div>
              ))}
          </div>
        </Card>
        );
      })()}
    </div>
  );
};
