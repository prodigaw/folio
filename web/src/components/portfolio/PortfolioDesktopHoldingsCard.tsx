import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Briefcase,
  CandlestickChart,
  ChevronDown,
  ChevronRight,
  GitCompareArrows,
} from 'lucide-react';
import type { WidgetInstance } from '../../context/WorkspaceLayoutContext';
import type { AggregatedPosition, StateResponse, SymbolSearchItem } from '../../types/api';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import type { useSymbolPrefetch } from '../../hooks/useSymbolPrefetch';
import type { useTableKeyboardNav } from '../../hooks/useTableKeyboardNav';
import {
  directionColor,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
} from '../../utils/format';
import {
  AnimatedNumber,
  Badge,
  Button,
  Card,
  DeltaPill,
  EmptyState,
  IconButton,
  PriceTick,
  Range52WBar,
  SearchInput,
  SegmentedControl,
  StatTile,
} from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';
import { ColumnVisibilityMenu, DataTableContainer } from '../ui/DataTable';
import { InlineMomentumSparkline, SymmetricPnlBar } from './InlineTrendVisuals';
import {
  DESKTOP_COL_OPTIONS,
  WeightBar,
  type DesktopColId,
  type MatrixView,
  type PositionSortKey,
  type QuickFilterKey,
} from './portfolioTypes';
import type { PortfolioFilteredStats } from './PortfolioMobileMatrix';

export interface PortfolioDesktopHoldingsCardProps {
  widget: WidgetInstance;
  state?: StateResponse;
  acctQuery: string | null;
  positions: AggregatedPosition[];
  scopedPositions: AggregatedPosition[];
  filteredPositions: AggregatedPosition[];
  sortedPositions: AggregatedPosition[];
  filteredStats: PortfolioFilteredStats;
  maxAbsUnrealized: number;
  search: string;
  setSearch: (val: string) => void;
  brokerFilter: 'ALL' | 'schwab' | 'ibkr';
  setBrokerFilter: (val: 'ALL' | 'schwab' | 'ibkr') => void;
  viewMode: MatrixView;
  setViewMode: (val: MatrixView) => void;
  quickFilter: QuickFilterKey;
  setQuickFilter: (val: QuickFilterKey) => void;
  quickFilterCounts: Record<QuickFilterKey, number>;
  desktopCols: Record<DesktopColId, boolean>;
  toggleDesktopCol: (key: DesktopColId) => void;
  resetDesktopCols: () => void;
  isDesktopColsCustom: boolean;
  expanded: Record<string, boolean>;
  setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  compareSymbols: string[];
  toggleCompareSymbol: (sym: string) => void;
  remoteSuggestions: SymbolSearchItem[];
  kbNav: ReturnType<typeof useTableKeyboardNav<AggregatedPosition>>;
  canTrade: boolean;
  privacy: boolean;
  onQuickPeek: (symbol: string) => void;
  onOpenTrade: (draft?: TradeDraft) => void;
  getPrefetchHandlers: ReturnType<typeof useSymbolPrefetch>['getPrefetchHandlers'];
  renderSortBtn: (key: PositionSortKey, label: string, align?: 'left' | 'right') => React.ReactNode;
  renderShortBadge: (isHtb?: boolean, isShortable?: boolean) => React.ReactNode;
}

export const PortfolioDesktopHoldingsCard: React.FC<PortfolioDesktopHoldingsCardProps> = ({
  widget,
  state,
  acctQuery,
  positions,
  scopedPositions,
  filteredPositions,
  sortedPositions,
  filteredStats,
  maxAbsUnrealized,
  search,
  setSearch,
  brokerFilter,
  setBrokerFilter,
  viewMode,
  setViewMode,
  quickFilter,
  setQuickFilter,
  quickFilterCounts,
  desktopCols,
  toggleDesktopCol,
  resetDesktopCols,
  isDesktopColsCustom,
  expanded,
  setExpanded,
  compareSymbols,
  toggleCompareSymbol,
  remoteSuggestions,
  kbNav,
  canTrade,
  privacy,
  onQuickPeek,
  onOpenTrade,
  getPrefetchHandlers,
  renderSortBtn,
  renderShortBadge,
}) => {
  const navigate = useNavigate();
  const [hoveredBarSym, setHoveredBarSym] = useState<string | null>(null);
  const byMV = useMemo(
    () => [...filteredPositions].sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0)),
    [filteredPositions]
  );

  return (
            <div className="hidden md:block h-full">
          <Card
            icon={<Briefcase className="h-4 w-4" />}
            title={widget.title || '多券商聚合持仓矩阵'}
            subtitle={
              widget.subtitle ||
              (acctQuery ? `当前账户筛选：${acctQuery}` : '支持 Schwab 整股 + IBKR 碎股合分账（单击速览，双击直达投研）')
            }
            action={
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder="代码 / 中文 / 拼音"
                  ariaLabel="搜索持仓代码或名称"
                  size="sm"
                  pill
                  className="flex-1 sm:flex-none sm:w-52"
                />
                <SegmentedControl<'ALL' | 'schwab' | 'ibkr'>
                  size="sm"
                  ariaLabel="按券商筛选持仓"
                  value={brokerFilter}
                  onChange={setBrokerFilter}
                  options={[
                    { value: 'ALL', label: '全券商' },
                    { value: 'schwab', label: 'Schwab' },
                    { value: 'ibkr', label: 'IBKR' },
                  ]}
                />
                <SegmentedControl<MatrixView>
                  size="sm"
                  ariaLabel="持仓矩阵视图模式"
                  value={viewMode}
                  onChange={setViewMode}
                  options={[
                    { value: 'overview', label: '综合' },
                    { value: 'momentum', label: '动量' },
                    { value: 'valuation', label: '估值分红' },
                  ]}
                />
                {viewMode === 'overview' && (
                  <ColumnVisibilityMenu<DesktopColId>
                    columns={DESKTOP_COL_OPTIONS}
                    visibleMap={desktopCols}
                    onToggle={toggleDesktopCol}
                    onReset={resetDesktopCols}
                    isCustomized={isDesktopColsCustom}
                    ariaLabel="自定义持仓表显示列"
                  />
                )}
              </div>
            }
          >
            {/* De-cardified Editorial Summary Band (eliminates card-inside-card) */}
            {positions.length > 0 && (
              <div className="editorial-band pt-1 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="eyebrow flex items-center gap-2">
                      <span>{filteredStats.isFiltered ? '筛选持仓净市值' : '组合持仓净市值'}</span>
                      <Badge tone="accent">{filteredPositions.length} 只标的</Badge>
                    </div>
                    <div className="flex flex-wrap items-baseline gap-3">
                      <span className="num text-[30px] sm:text-[38px] font-semibold tracking-[-0.03em] leading-none">
                        <AnimatedNumber
                          value={filteredStats.mv}
                          format={(v) => fmtMoney(v, privacy)}
                          fallback={privacy ? '••••' : '—'}
                          disabled={privacy}
                        />
                      </span>
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          className="num text-[13px] font-semibold"
                          style={{ color: directionColor(filteredStats.dayChange) }}
                        >
                          {fmtMoney(filteredStats.dayChange, privacy, true)}
                        </span>
                        <DeltaPill value={filteredStats.dayPct} text={fmtPct(filteredStats.dayPct)} />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-4 sm:gap-6 pt-3 lg:pt-0 lg:pl-6 border-t lg:border-t-0 lg:border-l">
                    <StatTile
                      label="累计浮盈"
                      value={fmtMoney(filteredStats.unrealizedPl, privacy, true)}
                      valueColor={directionColor(filteredStats.unrealizedPl)}
                      hint={filteredStats.unrealizedPct !== null ? fmtPct(filteredStats.unrealizedPct) : undefined}
                    />
                    <StatTile
                      label="账户可用现金"
                      value={fmtMoney(filteredStats.cash, privacy)}
                      hint={acctQuery || '多账户合计'}
                    />
                    <StatTile
                      label="Top 5 集中度"
                      value={`${filteredStats.top5.toFixed(1)}%`}
                      hint="前五大重仓占比"
                    />
                  </div>
                </div>

                {byMV.length > 0 && (() => {
                  const barColors = [
                    'var(--chart-1)',
                    'var(--chart-2)',
                    'var(--chart-3)',
                    'var(--chart-4)',
                    'var(--chart-5)',
                    'var(--chart-6)',
                    'var(--chart-7)',
                    'var(--text-muted)',
                  ];
                  return (
                    <div className="space-y-1.5">
                      <div
                        className="flex h-[8px] w-full overflow-hidden rounded-full gap-[2px]"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                        onMouseLeave={() => setHoveredBarSym(null)}
                      >
                        {byMV.slice(0, 8).map((p, i) => {
                          const w =
                            filteredStats.mv > 0
                              ? Math.max(2, ((p.market_value ?? 0) / filteredStats.mv) * 100)
                              : 0;
                          const dimmed = hoveredBarSym !== null && hoveredBarSym !== p.symbol;
                          return (
                            <button
                              key={p.symbol}
                              type="button"
                              title={`${p.symbol}: ${p.weight?.toFixed(1) ?? w.toFixed(1)}%（点击速览）`}
                              aria-label={`速览 ${p.symbol}，权重 ${p.weight?.toFixed(1) ?? w.toFixed(1)}%`}
                              onMouseEnter={() => setHoveredBarSym(p.symbol)}
                              onFocus={() => setHoveredBarSym(p.symbol)}
                              onBlur={() => setHoveredBarSym(null)}
                              onClick={() => onQuickPeek(p.symbol)}
                              className="h-full first:rounded-l-full last:rounded-r-full transition-all cursor-pointer"
                              style={{
                                width: `${w}%`,
                                backgroundColor: barColors[i % barColors.length],
                                opacity: dimmed ? 0.3 : 1,
                              }}
                            />
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                        {byMV.slice(0, 5).map((p, i) => {
                          const highlighted = hoveredBarSym === p.symbol;
                          const dimmed = hoveredBarSym !== null && !highlighted;
                          return (
                            <button
                              key={p.symbol}
                              type="button"
                              onMouseEnter={() => setHoveredBarSym(p.symbol)}
                              onMouseLeave={() => setHoveredBarSym(null)}
                              onClick={() => onQuickPeek(p.symbol)}
                              className="inline-flex items-center gap-1.5 num rounded-md px-1 py-0.5 -mx-1 cursor-pointer transition-opacity hover:bg-[var(--surface-hover)]"
                              style={{ opacity: dimmed ? 0.45 : 1 }}
                            >
                              <span
                                className="h-2 w-2 rounded-full shrink-0"
                                style={{ backgroundColor: barColors[i % barColors.length] }}
                              />
                              <span
                                className="font-semibold"
                                style={{ color: highlighted ? 'var(--accent)' : 'var(--text-secondary)' }}
                              >
                                {p.symbol}
                              </span>
                              <span>{p.weight !== null ? `${p.weight.toFixed(1)}%` : '—'}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Quick Multi-Dimensional Filter Chips */}
            {scopedPositions.length > 0 && (
              <div
                data-testid="portfolio-filter-chips"
                className="flex flex-wrap items-center gap-1.5 mb-3.5"
              >
                {(
                  [
                    { key: 'ALL', label: '全部', count: quickFilterCounts.ALL },
                    { key: 'UP', label: '今日上涨', count: quickFilterCounts.UP },
                    { key: 'DOWN', label: '今日回调', count: quickFilterCounts.DOWN },
                    { key: 'GAIN', label: '浮盈', count: quickFilterCounts.GAIN },
                    { key: 'LOSS', label: '浮亏', count: quickFilterCounts.LOSS },
                    { key: 'DIV', label: '高股息 ≥2%', count: quickFilterCounts.DIV },
                    { key: 'ETF', label: '仅 ETF', count: quickFilterCounts.ETF },
                  ] as Array<{ key: QuickFilterKey; label: string; count: number }>
                ).map((chip) => {
                  const active = quickFilter === chip.key;
                  const disabled = chip.key !== 'ALL' && chip.count === 0;
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      data-active={active ? 'true' : undefined}
                      onClick={() => setQuickFilter(active && chip.key !== 'ALL' ? 'ALL' : chip.key)}
                      className="filter-chip"
                    >
                      <span>{chip.label}</span>
                      <span
                        className="num text-[10px] rounded-full px-1.5 leading-[15px]"
                        style={
                          active
                            ? {
                                backgroundColor: 'color-mix(in srgb, var(--cta-text) 18%, transparent)',
                                color: 'var(--cta-text)',
                              }
                            : { backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }
                        }
                      >
                        {chip.count}
                      </span>
                    </button>
                  );
                })}
                {quickFilter !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => setQuickFilter('ALL')}
                    className="press text-[11.5px] font-semibold px-2 h-7 rounded-full cursor-pointer hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    清除筛选
                  </button>
                )}
              </div>
            )}

            {filteredPositions.length === 0 ? (
              <EmptyState
                title="当前持仓中未找到匹配标的"
                description={
                  remoteSuggestions.length > 0
                    ? '全市场检索到以下相关美股 / ETF，可直接进入投研或下单：'
                    : '可清除筛选条件，或使用顶部 ⌘K 搜索全市场美股'
                }
                action={
                  remoteSuggestions.length > 0 ? (
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {remoteSuggestions.map((it) => (
                        <Button
                          key={it.symbol}
                          variant="secondary"
                          size="sm"
                          onClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                        >
                          <CandlestickChart className="h-3.5 w-3.5" />
                          <span className="num font-bold">{it.symbol}</span>
                          {it.cn_name && <span>{it.cn_name}</span>}
                        </Button>
                      ))}
                    </div>
                  ) : undefined
                }
              />
            ) : (
              <>
                {/* Desktop Table */}
                <DataTableContainer className="hidden md:block" keyboardHint canTrade={canTrade}>
                  <table className="w-full dense-table [&_th]:!px-2 [&_td]:!px-2 text-left">
                    <thead>
                      <tr>
                        <th className="sticky-col-first">{renderSortBtn('symbol', '标的', 'left')}</th>
                        {(viewMode !== 'overview' || desktopCols.brokers) && <th>券商账户</th>}
                        {(viewMode !== 'overview' || desktopCols.quantity) && (
                          <th className="text-right">{renderSortBtn('quantity', '数量')}</th>
                        )}
                        {(viewMode !== 'overview' || desktopCols.avg_cost) && (
                          <th className="text-right">{renderSortBtn('avg_cost', '成本价')}</th>
                        )}
                        <th className="text-right">{renderSortBtn('last_price', '现价')}</th>
                        {viewMode === 'overview' && (
                          <>
                            {desktopCols.sparkline && <th className="text-right">20D 走势</th>}
                            <th className="text-right">{renderSortBtn('market_value', '市值')}</th>
                            <th className="text-right">{renderSortBtn('day_change_pct', '当日涨跌')}</th>
                            <th className="text-right">{renderSortBtn('unrealized_pl', '总浮盈')}</th>
                            {desktopCols.w52 && <th className="text-right hidden xl:table-cell">{renderSortBtn('w52', '52W 区间')}</th>}
                            {desktopCols.weight && <th className="text-right">{renderSortBtn('weight', '权重')}</th>}
                          </>
                        )}
                        {viewMode === 'momentum' && (
                          <>
                            <th className="text-right">20D 走势</th>
                            <th className="text-right">{renderSortBtn('day_change_pct', '今日')}</th>
                            <th className="text-right">{renderSortBtn('mom_5d', '5日')}</th>
                            <th className="text-right">{renderSortBtn('mom_20d', '20日')}</th>
                            <th className="text-right">{renderSortBtn('mom_ytd', 'YTD')}</th>
                          </>
                        )}
                        {viewMode === 'valuation' && (
                          <>
                            <th className="text-right">{renderSortBtn('pe', 'PE (TTM)')}</th>
                            <th className="text-right">{renderSortBtn('dividend_yield', '股息率')}</th>
                            <th className="text-right">{renderSortBtn('annual_dividend', '年化派息')}</th>
                            <th className="text-right">融券状态</th>
                          </>
                        )}
                        <th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedPositions.map((p, rowIdx) => {
                        const isExp = Boolean(expanded[p.symbol]);
                        const multiLots = p.lots.length > 1;
                        const isKbFocused = kbNav.activeKey === p.symbol;
                        const isCompared = compareSymbols.includes(p.symbol.toUpperCase());
                        const overviewTailCols = 2 + (desktopCols.weight ? 1 : 0);
                        return (
                          <React.Fragment key={p.symbol}>
                            <tr
                              ref={kbNav.getRowRef(p.symbol)}
                              data-kb-focused={isKbFocused ? 'true' : undefined}
                              {...getPrefetchHandlers(p.symbol)}
                              onClick={() => {
                                kbNav.setActiveIndex(rowIdx);
                                onQuickPeek(p.symbol);
                              }}
                              onDoubleClick={() => navigate(`/research/${encodeURIComponent(p.symbol)}`)}
                              tabIndex={0}
                              onFocus={() => kbNav.setActiveIndex(rowIdx)}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  navigate(`/research/${encodeURIComponent(p.symbol)}`);
                                } else if (e.key === ' ') {
                                  e.preventDefault();
                                  onQuickPeek(p.symbol);
                                }
                              }}
                              className="cursor-pointer"
                            >
                              <td className="sticky-col-first">
                                <div className="flex items-center gap-2">
                                  {multiLots ? (
                                    <button
                                      type="button"
                                      aria-label={isExp ? `收起 ${p.symbol} 分户明细` : `展开 ${p.symbol} 分户明细`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setExpanded((prev) => ({ ...prev, [p.symbol]: !prev[p.symbol] }));
                                      }}
                                      className="press inline-flex h-6 w-5 shrink-0 items-center justify-center rounded-lg cursor-pointer hover:bg-[var(--surface-subtle)]"
                                      style={{ color: 'var(--text-secondary)' }}
                                    >
                                      {isExp ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                    </button>
                                  ) : (
                                    <span className="w-5 shrink-0 inline-block" />
                                  )}
                                  <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} />
                                  <div className="min-w-0">
                                    <div className="num text-[13.5px] font-bold flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          kbNav.setActiveIndex(rowIdx);
                                          onQuickPeek(p.symbol);
                                        }}
                                        className="cursor-pointer hover:underline text-left"
                                        aria-label={`查看 ${p.symbol} 详情`}
                                      >
                                        {p.symbol}
                                      </button>
                                      {p.asset_type === 'ETF' && <Badge tone="accent">ETF</Badge>}
                                    </div>
                                    <div className="text-xs truncate max-w-[126px] 2xl:max-w-[180px]" style={{ color: 'var(--text-muted)' }}>
                                      {p.cn_name || p.description}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              {(viewMode !== 'overview' || desktopCols.brokers) && (
                                <td>
                                  <div className="flex flex-wrap items-center gap-1">
                                    {(p.brokers ?? []).map((b) => (
                                      <Badge key={b} tone={b === 'ibkr' ? 'info' : 'neutral'}>
                                        {b.toUpperCase()}
                                      </Badge>
                                    ))}
                                    {multiLots && (
                                      <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                        {p.lots.length}户
                                      </span>
                                    )}
                                  </div>
                                </td>
                              )}
                              {(viewMode !== 'overview' || desktopCols.quantity) && (
                                <td className="num text-right font-semibold">{fmtQty(p.quantity, privacy)}</td>
                              )}
                              {(viewMode !== 'overview' || desktopCols.avg_cost) && (
                                <td className="num text-right whitespace-nowrap">
                                  <div className="font-medium">{fmtPrice(p.avg_cost, privacy)}</div>
                                  {p.hifo_next_cost && (
                                    <div className="text-[10.5px] font-medium mt-0.5 whitespace-nowrap" style={{ color: 'var(--status-warning)' }}>
                                      HIFO {fmtPrice(p.hifo_next_cost, privacy)}
                                    </div>
                                  )}
                                </td>
                              )}
                              <td className="num text-right font-semibold">
                                <PriceTick value={p.last_price}>{fmtPrice(p.last_price)}</PriceTick>
                              </td>

                              {viewMode === 'overview' && (
                                <>
                                  {desktopCols.sparkline && (
                                    <td className="text-right">
                                      <InlineMomentumSparkline
                                        symbol={p.symbol}
                                        lastPrice={p.last_price}
                                        dayPct={p.day_change_pct}
                                        momentum={p.momentum}
                                        isDemo={Boolean(state?.is_demo)}
                                        width={54}
                                        height={20}
                                      />
                                    </td>
                                  )}
                                  <td className="num text-right font-semibold whitespace-nowrap">{fmtMoney(p.market_value, privacy)}</td>
                                  <td className="num text-right whitespace-nowrap">
                                    <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                                  </td>
                                  <td className="num text-right whitespace-nowrap">
                                    <div className="inline-flex flex-col items-end gap-0.5">
                                      <div className="font-semibold" style={{ color: directionColor(p.unrealized_pl) }}>
                                        {fmtMoney(p.unrealized_pl, privacy, true)}
                                      </div>
                                      <div className="flex items-center gap-1.5">
                                        {desktopCols.pnl_bar && maxAbsUnrealized > 0 && (
                                          <SymmetricPnlBar value={p.unrealized_pl} maxAbs={maxAbsUnrealized} width={40} height={4} />
                                        )}
                                        <span className="text-[11px]" style={{ color: directionColor(p.unrealized_pct) }}>
                                          {fmtPct(p.unrealized_pct)}
                                        </span>
                                      </div>
                                    </div>
                                  </td>
                                  {desktopCols.w52 && (
                                    <td className="text-right hidden xl:table-cell">
                                      <Range52WBar price={p.last_price} low={p.fund?.w52l} high={p.fund?.w52h} className="w-14" />
                                    </td>
                                  )}
                                  {desktopCols.weight && (
                                    <td className="num text-right">
                                      <div className="inline-flex flex-col items-end gap-1">
                                        <span className="font-medium">
                                          {p.weight !== null ? `${p.weight.toFixed(1)}%` : '—'}
                                        </span>
                                        <WeightBar pct={p.weight} />
                                      </div>
                                    </td>
                                  )}
                                </>
                              )}

                              {viewMode === 'momentum' && (
                                <>
                                  <td className="text-right">
                                    <InlineMomentumSparkline
                                      symbol={p.symbol}
                                      lastPrice={p.last_price}
                                      dayPct={p.day_change_pct}
                                      momentum={p.momentum}
                                      isDemo={Boolean(state?.is_demo)}
                                    />
                                  </td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                                  </td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.momentum?.['5d']} text={fmtPct(p.momentum?.['5d'])} />
                                  </td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.momentum?.['20d']} text={fmtPct(p.momentum?.['20d'])} />
                                  </td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.momentum?.['ytd']} text={fmtPct(p.momentum?.['ytd'])} />
                                  </td>
                                </>
                              )}

                              {viewMode === 'valuation' && (
                                <>
                                  <td className="num text-right font-medium">
                                    {p.fund?.pe ? Number(p.fund.pe).toFixed(1) : '—'}
                                  </td>
                                  <td className="num text-right font-medium">
                                    {p.dividend_yield !== null ? `${p.dividend_yield.toFixed(2)}%` : '—'}
                                  </td>
                                  <td className="num text-right font-medium">{fmtMoney(p.annual_dividend, privacy)}</td>
                                  <td className="text-right">{renderShortBadge(p.fund?.is_htb, p.fund?.is_shortable)}</td>
                                </>
                              )}

                              <td className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1">
                                  <div className={isCompared ? 'inline-flex' : 'row-actions inline-flex'}>
                                    <IconButton
                                      size="sm"
                                      active={isCompared}
                                      label={isCompared ? `移出对比 ${p.symbol}` : `加入横向对比 ${p.symbol}`}
                                      aria-pressed={isCompared}
                                      onClick={() => toggleCompareSymbol(p.symbol)}
                                    >
                                      <GitCompareArrows className="h-3.5 w-3.5" />
                                    </IconButton>
                                  </div>
                                  <div className="row-actions inline-flex items-center gap-1">
                                    <IconButton
                                      size="sm"
                                      label="深度投研"
                                      onClick={() => navigate(`/research/${encodeURIComponent(p.symbol)}`)}
                                    >
                                      <CandlestickChart className="h-3.5 w-3.5" />
                                    </IconButton>
                                    {canTrade && (
                                      <Button
                                        variant="soft"
                                        size="xs"
                                        className="rounded-full px-2.5"
                                        onClick={() =>
                                          onOpenTrade({ symbol: p.symbol, side: 'BUY', account_hash: p.lots[0]?.account_id })
                                        }
                                      >
                                        交易
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              </td>
                            </tr>

                            {isExp &&
                              p.lots.map((lot) => (
                                <tr
                                  key={`${p.symbol}-${lot.account_id}`}
                                  data-expanded-sub="true"
                                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                                >
                                  <td
                                    className="sticky-col-first pl-12 text-xs"
                                    colSpan={viewMode !== 'overview' || desktopCols.brokers ? 2 : 1}
                                  >
                                    <div className="flex items-center gap-2">
                                      <span
                                        className="h-1.5 w-1.5 rounded-full shrink-0"
                                        style={{ backgroundColor: 'var(--accent)' }}
                                      />
                                      <span className="font-semibold">{lot.account}</span>
                                      <Badge tone={lot.broker === 'ibkr' ? 'info' : 'neutral'}>
                                        {(lot.broker || 'schwab').toUpperCase()}
                                      </Badge>
                                    </div>
                                  </td>
                                  {(viewMode !== 'overview' || desktopCols.quantity) && (
                                    <td className="num text-right text-xs font-medium">{fmtQty(lot.quantity, privacy)}</td>
                                  )}
                                  {(viewMode !== 'overview' || desktopCols.avg_cost) && (
                                    <td className="num text-right text-xs">{fmtPrice(lot.avg_cost, privacy)}</td>
                                  )}
                                  <td />
                                  {viewMode === 'overview' ? (
                                    <>
                                      {desktopCols.sparkline && <td />}
                                      <td className="num text-right text-xs font-medium">{fmtMoney(lot.market_value, privacy)}</td>
                                      <td
                                        colSpan={overviewTailCols}
                                        className="num text-right text-xs"
                                        style={{ color: 'var(--text-muted)' }}
                                      >
                                        占该标的比例 {lot.share_pct.toFixed(1)}%
                                      </td>
                                      {desktopCols.w52 && <td className="hidden xl:table-cell" />}
                                    </>
                                  ) : (
                                    <td
                                      colSpan={viewMode === 'momentum' ? 5 : 4}
                                      className="num text-right text-xs"
                                      style={{ color: 'var(--text-muted)' }}
                                    >
                                      市值 {fmtMoney(lot.market_value, privacy)} · 占该标的比例 {lot.share_pct.toFixed(1)}%
                                    </td>
                                  )}
                                  <td className="text-right">
                                    {canTrade && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenTrade({ symbol: p.symbol, side: 'SELL', account_hash: lot.account_id })
                                        }
                                        className="press rounded-full px-2.5 py-1 text-[11.5px] font-semibold cursor-pointer"
                                        style={{ backgroundColor: 'var(--market-down-soft)', color: 'var(--market-down)' }}
                                      >
                                        从此户卖出
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
              </>
            )}
          </Card>
            </div>
  );
};
