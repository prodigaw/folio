import React from 'react';
import { useNavigate } from 'react-router-dom';
import { CandlestickChart, ChevronDown, ChevronUp, GitCompareArrows, SlidersHorizontal } from 'lucide-react';
import type { AggregatedPosition, SymbolSearchItem } from '../../types/api';
import { directionColor, fmtCompactMoney, fmtMoney, fmtPct } from '../../utils/format';
import { AnimatedNumber, Button, EmptyState, SearchInput, SegmentedControl } from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';
import {
  MOBILE_COL_META,
  type MobileColGroup,
  type MobileColId,
  type PositionSortKey,
  type QuickFilterKey,
} from './portfolioTypes';

export interface PortfolioFilteredStats {
  isFiltered: boolean;
  mv: number;
  dayChange: number;
  dayPct: number | null;
  unrealizedPl: number;
  unrealizedPct: number | null;
  cash: number;
  top5: number;
}

export interface PortfolioMobileMatrixProps {
  positions: AggregatedPosition[];
  filteredPositions: AggregatedPosition[];
  sortedPositions: AggregatedPosition[];
  filteredStats: PortfolioFilteredStats;
  search: string;
  setSearch: (val: string) => void;
  brokerFilter: 'ALL' | 'schwab' | 'ibkr';
  setBrokerFilter: React.Dispatch<React.SetStateAction<'ALL' | 'schwab' | 'ibkr'>>;
  quickFilter: QuickFilterKey;
  setQuickFilter: (val: QuickFilterKey) => void;
  quickFilterCounts: Record<QuickFilterKey, number>;
  compareSymbols: string[];
  toggleCompareSymbol: (sym: string) => void;
  colOrderOpen: boolean;
  setColOrderOpen: React.Dispatch<React.SetStateAction<boolean>>;
  mobileColGroup: MobileColGroup;
  setMobileColGroup: (group: MobileColGroup) => void;
  activeMobileCols: MobileColId[];
  moveMobileCol: (group: MobileColGroup, idx: number, dir: -1 | 1) => void;
  resetMobileCols: (group: MobileColGroup) => void;
  remoteSuggestions: SymbolSearchItem[];
  mobileScrolledX: boolean;
  setMobileScrolledX: (v: boolean) => void;
  onQuickPeek: (sym: string) => void;
  privacy: boolean;
  renderSortBtn: (key: PositionSortKey, label: string, align?: 'left' | 'right') => React.ReactNode;
  renderMobileCell: (colId: MobileColId, p: AggregatedPosition) => React.ReactNode;
}

export const PortfolioMobileMatrix: React.FC<PortfolioMobileMatrixProps> = ({
  positions,
  filteredPositions,
  sortedPositions,
  filteredStats,
  search,
  setSearch,
  brokerFilter,
  setBrokerFilter,
  quickFilter,
  setQuickFilter,
  quickFilterCounts,
  compareSymbols,
  toggleCompareSymbol,
  colOrderOpen,
  setColOrderOpen,
  mobileColGroup,
  setMobileColGroup,
  activeMobileCols,
  moveMobileCol,
  resetMobileCols,
  remoteSuggestions,
  mobileScrolledX,
  setMobileScrolledX,
  onQuickPeek,
  privacy,
  renderSortBtn,
  renderMobileCell,
}) => {
  const navigate = useNavigate();

  return (
    <section
      data-testid="mobile-portfolio-matrix"
      className="md:hidden -mx-3"
    >
              {/* Compact Summary Strip */}
              {positions.length > 0 && (
                <div
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                  style={{
                    background: 'linear-gradient(90deg, var(--accent-soft), transparent 72%)',
                    borderTop: '1px solid var(--border)',
                    borderBottom: '1px solid var(--border)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      <span>{filteredStats.isFiltered ? '筛选净市值' : '持仓净市值'}</span>
                      <span className="num font-semibold" style={{ color: 'var(--accent)' }}>
                        {filteredPositions.length}只
                      </span>
                    </div>
                    <div className="num text-[18px] font-bold tracking-tight leading-tight mt-0.5">
                      <AnimatedNumber
                        value={filteredStats.mv}
                        format={(v) => fmtMoney(v, privacy)}
                        fallback={privacy ? '••••' : '—'}
                        disabled={privacy}
                      />
                    </div>
                  </div>
                  <div className="text-right shrink-0 num">
                    <div className="text-[12px] font-semibold" style={{ color: directionColor(filteredStats.dayChange) }}>
                      今日 {fmtCompactMoney(filteredStats.dayChange, privacy, true)}{' '}
                      {filteredStats.dayPct !== null ? `(${fmtPct(filteredStats.dayPct)})` : ''}
                    </div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      浮盈{' '}
                      <strong style={{ color: directionColor(filteredStats.unrealizedPl) }}>
                        {fmtCompactMoney(filteredStats.unrealizedPl, privacy, true)}
                      </strong>
                      {' · '}Top5 {filteredStats.top5.toFixed(0)}%
                    </div>
                  </div>
                </div>
              )}

              {/* Compact Search + Broker + Column Group Strip */}
              <div
                className="px-3 py-2 space-y-2"
                style={{ borderBottom: '1px solid var(--border)' }}
              >
                <div className="flex items-center gap-1.5">
                  <SearchInput
                    value={search}
                    onChange={setSearch}
                    placeholder="搜代码 / 中文 / 拼音"
                    ariaLabel="移动端持仓搜索"
                    size="sm"
                    pill
                    className="flex-1 min-w-0"
                  />

                  <button
                    type="button"
                    onClick={() =>
                      setBrokerFilter((prev) => (prev === 'ALL' ? 'schwab' : prev === 'schwab' ? 'ibkr' : 'ALL'))
                    }
                    className="kline-chip-btn press shrink-0 h-8 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
                    data-active={brokerFilter !== 'ALL' ? 'true' : undefined}
                    aria-pressed={brokerFilter !== 'ALL'}
                  >
                    {brokerFilter === 'ALL' ? '全券商' : brokerFilter.toUpperCase()}
                  </button>

                  <button
                    type="button"
                    onClick={() => setColOrderOpen((v) => !v)}
                    aria-label="自定义列顺序"
                    aria-expanded={colOrderOpen}
                    data-active={colOrderOpen ? 'true' : undefined}
                    className="kline-chip-btn press shrink-0 h-8 rounded-full px-2.5 inline-flex items-center gap-1 text-[11.5px] font-semibold cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>列序</span>
                  </button>
                </div>

                <SegmentedControl<MobileColGroup>
                  size="xs"
                  block
                  value={mobileColGroup}
                  onChange={setMobileColGroup}
                  options={[
                    { value: 'pl', label: '盈亏' },
                    { value: 'hifo', label: 'HIFO成本' },
                    { value: 'momentum', label: '动量' },
                    { value: 'valuation', label: '估值' },
                  ]}
                />

                {/* Mobile Quick Filter Chips */}
                {positions.length > 0 && (
                  <div
                    role="group"
                    aria-label="移动端快捷筛选"
                    className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5"
                  >
                    {(
                      [
                        { key: 'ALL', label: '全部' },
                        { key: 'UP', label: '今日涨' },
                        { key: 'DOWN', label: '今日跌' },
                        { key: 'GAIN', label: '盈利' },
                        { key: 'LOSS', label: '亏损' },
                        { key: 'DIV', label: '高股息' },
                        { key: 'ETF', label: 'ETF' },
                      ] as Array<{ key: QuickFilterKey; label: string }>
                    ).map((chip) => {
                      const active = quickFilter === chip.key;
                      const cnt = quickFilterCounts[chip.key];
                      return (
                        <button
                          key={chip.key}
                          type="button"
                          onClick={() => setQuickFilter(chip.key)}
                          data-active={active ? 'true' : undefined}
                          aria-pressed={active}
                          className="kline-chip-btn press shrink-0 h-7 rounded-full px-2.5 inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
                        >
                          <span>{chip.label}</span>
                          <span className="num opacity-75">{cnt}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {colOrderOpen && (
                  <div
                    data-testid="mobile-col-order-panel"
                    className="rounded-2xl p-2.5 space-y-2 text-xs"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                        调整右侧 {activeMobileCols.length} 列顺序（前 3 列默认显示，右侧列横滑可见）
                      </span>
                      <button
                        type="button"
                        onClick={() => resetMobileCols(mobileColGroup)}
                        className="text-[11px] font-semibold shrink-0 cursor-pointer hover:underline"
                        style={{ color: 'var(--accent)' }}
                      >
                        恢复默认
                      </button>
                    </div>
                    <div
                      className="rounded-xl overflow-hidden divide-y"
                      style={{
                        backgroundColor: 'var(--surface)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      {activeMobileCols.map((colId, idx) => (
                        <div
                          key={colId}
                          className="flex items-center justify-between gap-2 px-2.5 py-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="num inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10.5px] font-bold"
                              style={
                                idx < 3
                                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                                  : { backgroundColor: 'var(--surface-inset)', color: 'var(--text-muted)' }
                              }
                            >
                              {idx + 1}
                            </span>
                            <span className="font-semibold text-[12px]">{MOBILE_COL_META[colId].label}</span>
                            <span
                              className="text-[10px] rounded-full px-1.5 py-0.5"
                              style={
                                idx < 3
                                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                                  : { backgroundColor: 'var(--surface-inset)', color: 'var(--text-muted)' }
                              }
                            >
                              {idx < 3 ? '默认显示' : '滑动可见'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              aria-label={`上移${MOBILE_COL_META[colId].label}`}
                              onClick={() => moveMobileCol(mobileColGroup, idx, -1)}
                              className="press inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer disabled:opacity-30 disabled:cursor-default"
                              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text)' }}
                            >
                              <ChevronUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === activeMobileCols.length - 1}
                              aria-label={`下移${MOBILE_COL_META[colId].label}`}
                              onClick={() => moveMobileCol(mobileColGroup, idx, 1)}
                              className="press inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer disabled:opacity-30 disabled:cursor-default"
                              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text)' }}
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {filteredPositions.length === 0 ? (
                <div className="px-3 py-4">
                  <EmptyState
                    title="当前持仓中未找到匹配标的"
                    description={
                      remoteSuggestions.length > 0
                        ? '全市场检索到以下相关美股 / ETF，可直接进入投研：'
                        : '可清除筛选条件，或使用顶部搜索全市场美股'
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
                </div>
              ) : (
                <div
                  data-testid="mobile-portfolio-scroller"
                  className="isolate w-full overflow-x-auto no-scrollbar overscroll-x-contain"
                  style={{ backgroundColor: 'var(--bg)' }}
                  onScroll={(e) => setMobileScrolledX(e.currentTarget.scrollLeft > 4)}
                >
                  <div className={activeMobileCols.length >= 5 ? 'w-[142%] min-w-[468px]' : 'w-[121%] min-w-[396px]'}>
                    {/* Sticky-Left + Scrollable-Right Table Header (3 visible + remaining revealed on swipe) */}
                    <div
                      data-testid="mobile-portfolio-header"
                      className={`grid ${
                        activeMobileCols.length >= 5
                          ? 'grid-cols-[43fr_19fr_18fr_20fr_21fr_21fr]'
                          : 'grid-cols-[43fr_19fr_18fr_20fr_21fr]'
                      } items-center text-[10.5px] font-semibold`}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        color: 'var(--text-muted)',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div
                        className="sticky left-0 z-[1] pl-2.5 pr-1.5 py-1.5"
                        style={{
                          backgroundColor: 'var(--surface-inset)',
                          boxShadow: mobileScrolledX ? '6px 0 12px -6px var(--sticky-col-shadow)' : undefined,
                          borderRight: mobileScrolledX ? '1px solid var(--border)' : undefined,
                        }}
                      >
                        {renderSortBtn('symbol', '标的', 'left')}
                      </div>
                      {activeMobileCols.map((colId, idx) => (
                        <div
                          key={colId}
                          className={`py-1.5 px-1 ${
                            idx === activeMobileCols.length - 1 ? 'pr-3' : idx === 2 ? 'pr-2' : ''
                          }`}
                        >
                          {renderSortBtn(MOBILE_COL_META[colId].sortKey, MOBILE_COL_META[colId].label)}
                        </div>
                      ))}
                    </div>

                    {/* Compact Financial Rows — sticky symbol column + horizontally scrollable right metrics */}
                    <div>
                      {sortedPositions.map((p) => {
                        const displayName = p.cn_name || p.description || '';
                        const isCompared = compareSymbols.includes(p.symbol);
                        return (
                          <div
                            key={p.symbol}
                            role="button"
                            tabIndex={0}
                            onClick={() => onQuickPeek(p.symbol)}
                            onKeyDown={(e) => {
                              if (e.target !== e.currentTarget) return;
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onQuickPeek(p.symbol);
                              }
                            }}
                            className={`row-hover w-full grid ${
                              activeMobileCols.length >= 5
                                ? 'grid-cols-[43fr_19fr_18fr_20fr_21fr_21fr]'
                                : 'grid-cols-[43fr_19fr_18fr_20fr_21fr]'
                            } items-center text-left cursor-pointer num`}
                            style={{
                              borderBottom: '1px solid var(--border)',
                            }}
                          >
                            <div
                              className="sticky left-0 z-[1] min-w-0 pl-2.5 pr-1.5 py-2.5"
                              style={{
                                backgroundColor: 'var(--bg)',
                                boxShadow: mobileScrolledX ? '6px 0 12px -6px var(--sticky-col-shadow)' : undefined,
                                borderRight: mobileScrolledX ? '1px solid var(--border)' : undefined,
                              }}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="sm" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1">
                                    <span className="text-[13px] font-bold tracking-tight truncate">{p.symbol}</span>
                                    {p.asset_type === 'ETF' ? (
                                      <span
                                        className="rounded px-1 text-[9.5px] font-bold leading-[15px] shrink-0"
                                        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                                      >
                                        ETF
                                      </span>
                                    ) : p.lots.length > 1 ? (
                                      <span
                                        className="rounded px-1 text-[9.5px] font-semibold leading-[15px] shrink-0"
                                        style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                                      >
                                        {p.lots.length}户
                                      </span>
                                    ) : p.brokers?.[0] === 'ibkr' ? (
                                      <span
                                        className="rounded px-1 text-[9.5px] font-semibold leading-[15px] shrink-0"
                                        style={{ backgroundColor: 'var(--status-info-soft)', color: 'var(--status-info)' }}
                                      >
                                        IB
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="flex items-center justify-between gap-1 mt-0.5">
                                    <span className="text-[11px] leading-tight truncate" style={{ color: 'var(--text-muted)' }}>
                                      {displayName || '—'}
                                    </span>
                                    <button
                                      type="button"
                                      aria-label={isCompared ? `移出对比 ${p.symbol}` : `加入横向对比 ${p.symbol}`}
                                      aria-pressed={isCompared}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleCompareSymbol(p.symbol);
                                      }}
                                      className={`press shrink-0 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9.5px] font-semibold cursor-pointer transition-colors ${
                                        isCompared
                                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                          : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                                      }`}
                                    >
                                      <GitCompareArrows className="h-2.5 w-2.5" />
                                      <span>PK</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </div>

                            {activeMobileCols.map((colId, idx) => (
                              <div
                                key={colId}
                                className={`min-w-0 py-2.5 px-1 ${
                                  idx === activeMobileCols.length - 1 ? 'pr-3' : idx === 2 ? 'pr-2' : ''
                                }`}
                              >
                                {renderMobileCell(colId, p)}
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </section>
  );
};
