import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Scissors } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { useTaxHarvestQuery } from '../../hooks/useAppQueries';
import { useSymbolPrefetch } from '../../hooks/useSymbolPrefetch';
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from '../../utils/format';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  DeltaPill,
  EmptyState,
  QueryErrorPanel,
  Skeleton,
  StatTile,
} from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';
import { parseStrictNumber } from '../lab/labUtils';

const TAX_RATE_PRESETS = [
  { key: 'cn_w8ben', label: 'CN 居民 / W-8BEN (20%)', st: '20', lt: '20' },
  { key: 'nra_us', label: 'NRA 美端 (0%)', st: '0', lt: '0' },
  { key: 'us_resident', label: 'US 居民 (35%/15%)', st: '35', lt: '15' },
] as const;

function formatAccountBrokerSubtitle(accountLabel: string, broker: string): string {
  const bUp = (broker || '').toUpperCase();
  if (!bUp || accountLabel.toUpperCase().includes(bUp)) return accountLabel;
  return `${accountLabel} · ${bUp}`;
}

export const TaxHarvestPanel: React.FC<{
  enabled?: boolean;
  hasPortfolio?: boolean;
  canTrade: boolean;
  onOpenTrade?: (draft?: TradeDraft) => void;
}> = ({ enabled = true, hasPortfolio = true, canTrade, onOpenTrade }) => {
  const { privacy, accountScope } = usePreferences();
  const { getPrefetchHandlers } = useSymbolPrefetch(hasPortfolio, canTrade);

  const [stRateText, setStRateText] = useState('20');
  const [ltRateText, setLtRateText] = useState('20');
  const [appliedStRate, setAppliedStRate] = useState(20);
  const [appliedLtRate, setAppliedLtRate] = useState(20);

  const applyTaxPreset = (st: string, lt: string) => {
    setStRateText(st);
    setLtRateText(lt);
    const stN = Number(st);
    const ltN = Number(lt);
    if (Number.isFinite(stN)) setAppliedStRate(stN);
    if (Number.isFinite(ltN)) setAppliedLtRate(ltN);
  };

  const stRateNum = parseStrictNumber(stRateText);
  const ltRateNum = parseStrictNumber(ltRateText);
  const stRateErr =
    stRateNum === null || stRateNum < 0 || stRateNum > 55 ? '短期税率须在 0%–55% 之间' : '';
  const ltRateErr =
    ltRateNum === null || ltRateNum < 0 || ltRateNum > 35 ? '长期税率须在 0%–35% 之间' : '';

  useEffect(() => {
    if (stRateErr || stRateNum === null) return;
    if (stRateNum === appliedStRate) return;
    const t = window.setTimeout(() => setAppliedStRate(stRateNum), 200);
    return () => window.clearTimeout(t);
  }, [stRateErr, stRateNum, appliedStRate]);

  useEffect(() => {
    if (ltRateErr || ltRateNum === null) return;
    if (ltRateNum === appliedLtRate) return;
    const t = window.setTimeout(() => setAppliedLtRate(ltRateNum), 200);
    return () => window.clearTimeout(t);
  }, [ltRateErr, ltRateNum, appliedLtRate]);

  const {
    data: harvest,
    isLoading: harvestLoading,
    isError: harvestError,
    error: harvestErrObj,
    refetch: refetchHarvest,
  } = useTaxHarvestQuery(appliedStRate, appliedLtRate, accountScope, enabled);

  const washFlagged = harvest?.wash_sale_flagged ?? 0;

  return (
    <div className="space-y-4" data-testid="tax-harvest-panel">
      {/* Unified Meridian 4-column hairline KPI ribbon */}
      <div className="metric-ribbon grid grid-cols-2 lg:grid-cols-4 overflow-hidden">
        <div className="px-4 py-3.5">
          <StatTile
            size="lg"
            label="净可节税额（无洗售风险）"
            value={harvestError ? '—' : fmtMoney(harvest?.clean_est_savings ?? 0, privacy)}
            valueColor="var(--accent)"
            hint="排除近 30 天买单批次后净省税"
          />
        </div>
        <div className="px-4 py-3.5" style={{ borderLeft: '1px solid var(--border)' }}>
          <StatTile
            size="lg"
            label="可收割浮亏总额"
            value={harvestError ? '—' : fmtMoney(harvest?.total_harvest_loss ?? 0, privacy)}
            valueColor={!harvestError && (harvest?.total_harvest_loss ?? 0) < 0 ? 'var(--market-down)' : undefined}
            hint="按 HIFO 高成本批次优先口径"
          />
        </div>
        <div
          className="px-4 py-3.5 border-t lg:border-t-0 lg:border-l"
          style={{ borderColor: 'var(--border)' }}
        >
          <StatTile
            size="lg"
            label="浮亏税批数量"
            value={harvestError ? '—' : `${harvest?.candidate_count ?? 0} 笔`}
            hint={`短期 ${appliedStRate}% / 长期 ${appliedLtRate}%`}
          />
        </div>
        <div
          className="px-4 py-3.5 border-t lg:border-t-0"
          style={{ borderLeft: '1px solid var(--border)', borderTopColor: 'var(--border)' }}
        >
          <StatTile
            size="lg"
            label="IRS 30天洗售参考"
            value={harvestError ? '—' : `${washFlagged} 笔`}
            valueColor={
              harvestError
                ? undefined
                : washFlagged > 0
                ? 'var(--status-warning)'
                : 'var(--status-success)'
            }
            hint={
              harvestError
                ? '数据加载失败，请重试'
                : washFlagged > 0
                ? '存在近期同标的买入（NRA 仅供参考）'
                : '已确认：近 30 天无同标的买入'
            }
          />
        </div>
      </div>

      <Card
        icon={<Scissors className="h-4 w-4" />}
        title="HIFO 浮亏税批扫描器 & 替代 ETF 建议"
        subtitle={
          harvest?.note ||
          '扫描各券商账户开放税批，支持切换税务身份预设并标注 IRS §1091 30 天洗售参考提示'
        }
        headerDivider
        action={
          <div className="flex flex-col items-end gap-2">
            <div className="flex flex-wrap items-center justify-end gap-1.5" role="group" aria-label="税务身份预设">
              {TAX_RATE_PRESETS.map((preset) => {
                const active = stRateText.trim() === preset.st && ltRateText.trim() === preset.lt;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    aria-pressed={active}
                    data-active={active ? 'true' : undefined}
                    onClick={() => applyTaxPreset(preset.st, preset.lt)}
                    className="filter-chip"
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label
                className="field-group inline-flex items-center gap-2 rounded-[var(--radius-control)] px-3 h-9"
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  border: `1px solid ${stRateErr ? 'var(--status-danger)' : 'var(--border)'}`,
                }}
              >
                <span style={{ color: 'var(--text-muted)' }}>短期税率%</span>
                <input
                  type="number"
                  min={0}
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
                className="field-group inline-flex items-center gap-2 rounded-[var(--radius-control)] px-3 h-9"
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  border: `1px solid ${ltRateErr ? 'var(--status-danger)' : 'var(--border)'}`,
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
        <AlertBanner tone="info" className="mb-4 text-[12px]">
          IRS §1091 30 天洗售规则对非美国税务居民（NRA / W-8BEN）账户仅为参考提示；中国大陆税务居民境外股票买卖价差适用{' '}
          <strong>20% 统一税率</strong>（不区分长短期），须于次年 <strong>3 月 1 日 – 6 月 30 日</strong> 凭券商年度结单及 Form 1042-S 自行申报。
        </AlertBanner>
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
            <div className="md:hidden divide-y" style={{ borderColor: 'var(--border)' }}>
              {harvest.candidates.map((c) => (
                <div
                  key={c.lot_id}
                  className="py-3.5 first:pt-1 last:pb-1 space-y-2.5"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <TickerBadge symbol={c.symbol} size="sm" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Link
                            to={`/research/${encodeURIComponent(c.symbol)}`}
                            {...getPrefetchHandlers(c.symbol)}
                            className="num text-[16px] font-bold tracking-tight hover:underline"
                          >
                            {c.symbol}
                          </Link>
                          <Badge tone={c.term === 'LONG' ? 'accent' : 'neutral'}>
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

                  <div className="grid grid-cols-2 gap-3 text-[12px]">
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>股数 / 成本 → 现价</div>
                      <div className="num font-semibold mt-0.5">{fmtQty(c.quantity, privacy)} 股</div>
                      <div className="num text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                        {privacy ? '••••' : fmtPrice(c.unit_cost)} → {fmtPrice(c.current_price)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div style={{ color: 'var(--text-muted)' }}>预计节税</div>
                      <div className="num text-[17px] font-bold mt-0.5" style={{ color: 'var(--accent)' }}>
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
                    </div>
                    {(() => {
                      const sellQty = c.fractional_supported ? c.quantity : Math.floor(c.quantity);
                      const wholeShareBlocked = !c.fractional_supported && sellQty <= 0;
                      return (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!canTrade || !onOpenTrade || wholeShareBlocked}
                          title={
                            !canTrade
                              ? '访客演示模式或交易通道关闭，暂不开放实盘预检下单'
                              : wholeShareBlocked
                              ? '该批次不足 1 整股且当前账户不支持碎股卖出'
                              : '进入委托抽屉预检卖出'
                          }
                          onClick={() =>
                            onOpenTrade?.({
                              symbol: c.symbol,
                              side: 'SELL',
                              quantity: sellQty,
                              account_hash: c.account_id,
                            })
                          }
                        >
                          预检卖出
                        </Button>
                      );
                    })()}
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
                              {...getPrefetchHandlers(c.symbol)}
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
                        <Badge tone={c.term === 'LONG' ? 'accent' : 'neutral'}>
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
                      <td className="text-right num text-[14px] font-bold whitespace-nowrap" style={{ color: 'var(--accent)' }}>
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
                        {(() => {
                          const sellQty = c.fractional_supported ? c.quantity : Math.floor(c.quantity);
                          const wholeShareBlocked = !c.fractional_supported && sellQty <= 0;
                          return (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={!canTrade || !onOpenTrade || wholeShareBlocked}
                              title={
                                !canTrade
                                  ? '访客演示模式或交易通道关闭，暂不开放实盘预检下单'
                                  : wholeShareBlocked
                                  ? '该批次不足 1 整股且当前账户不支持碎股卖出'
                                  : '进入委托抽屉预检卖出'
                              }
                              onClick={() =>
                                onOpenTrade?.({
                                  symbol: c.symbol,
                                  side: 'SELL',
                                  quantity: sellQty,
                                  account_hash: c.account_id,
                                })
                              }
                            >
                              预检卖出
                            </Button>
                          );
                        })()}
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
  );
};
