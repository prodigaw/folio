import React from 'react';
import { ArrowRight, ReceiptText } from 'lucide-react';
import type { DividendLedgerReport, LedgerSummary } from '../../types/api';
import { fmtMoney } from '../../utils/format';
import { AlertBanner, Badge } from '../ui/Primitives';

function formatTaxProfileLabel(profile?: string): string {
  if (!profile) return 'CN NRA / W-8BEN';
  const normalized = profile.trim().toUpperCase();
  if (normalized === 'CN_NRA_W8BEN') return 'CN NRA / W-8BEN (综合 20%)';
  if (normalized === 'US_RESIDENT') return 'US 税务居民';
  return profile;
}

/** Neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, tab, CR, or leading whitespace + formula) on text CSV cells. */
export function csvSafeCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  const str = String(value);
  const needsFormulaGuard = /^[\s\r\n]*[=+\-@]|^[\t\r\n]/.test(str);
  const safe = needsFormulaGuard ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildAnnualTaxSummaryCsv(params: {
  summary?: LedgerSummary;
  divData?: DividendLedgerReport;
  method: string;
  accountScope: string;
  year?: number;
}): string {
  const { summary, divData, method, accountScope, year = new Date().getFullYear() } = params;
  const totalRealized = summary?.total_realized_pl ?? 0;
  const estCnCapGainsTax = Math.max(0, totalRealized) * 0.2;
  const receivedTotal = divData?.received_total ?? summary?.dividends_cash ?? 0;
  // Standard CN W-8BEN treaty ratio: received cash from US broker is after 10% US WHT (0.9x gross).
  const estReceivedGross = receivedTotal > 0 ? receivedTotal / 0.9 : 0;
  const estReceivedUsWht = estReceivedGross * 0.1;
  const estReceivedCnTopUp = estReceivedGross * 0.1;

  const projectedAnnual = divData?.projected_annual ?? 0;
  const estUsWht = divData?.est_us_withholding ?? projectedAnnual * 0.1;
  const estCnTopUp = divData?.est_cn_top_up_tax ?? projectedAnnual * 0.1;
  const estNetAnnual =
    divData?.est_net_annual_after_tax ?? Math.max(0, projectedAnnual - estUsWht - estCnTopUp);
  const estNetYield = divData?.est_net_yield_pct ?? (divData?.portfolio_yield ?? 0) * 0.8;

  const rows: Array<Array<string | number>> = [
    ['分类', '项目', '日期/口径', '账户/标的', '金额(USD)', '备注'],
    ['申报概览', '税务身份口径', `${year} 年度参考`, accountScope || 'ALL', '', formatTaxProfileLabel(divData?.tax_profile)],
    ['资本利得', '已实现总盈亏', method.toUpperCase(), accountScope || 'ALL', Number(totalRealized.toFixed(2)), '财产转让所得（不含未实现浮盈）'],
    ['资本利得', '其中短期利得(<=365d)', method.toUpperCase(), accountScope || 'ALL', Number((summary?.short_term_pl ?? 0).toFixed(2)), 'CN 居民不区分长短期，统一 20%'],
    ['资本利得', '其中长期利得(>365d)', method.toUpperCase(), accountScope || 'ALL', Number((summary?.long_term_pl ?? 0).toFixed(2)), 'CN 居民不区分长短期，统一 20%'],
    ['资本利得', 'CN 20% 预计已实现利得税', 'max(0, 盈亏) * 20%', accountScope || 'ALL', Number(estCnCapGainsTax.toFixed(2)), '仅供参考，以券商结单与次年 3/1-6/30 汇算为准'],
    ['股息红利', '已入账股息实收(券商净额)', '历史/当前窗口', accountScope || 'ALL', Number(receivedTotal.toFixed(2)), '以 Form 1042-S 与 Activity Statement 为准'],
    ['股息红利', '估算对应税前股息(按10%预扣倒算)', '实收 / 0.90', accountScope || 'ALL', Number(estReceivedGross.toFixed(2)), '仅标准美股 W-8BEN 10% 协定税率估算'],
    ['股息红利', '估算美国已预扣税 (10% WHT)', '可抵免上限 20%', accountScope || 'ALL', Number(estReceivedUsWht.toFixed(2)), '需留存 Form 1042-S 抵免凭证'],
    ['股息红利', '估算国内预计补缴差额 (10%)', '20% - 10% 抵免', accountScope || 'ALL', Number(estReceivedCnTopUp.toFixed(2)), '次年 3 月 1 日 - 6 月 30 日自行申报'],
    ['年化预估', '税前预计年股息', '当前持仓', accountScope || 'ALL', Number(projectedAnnual.toFixed(2)), `税前股息率 ${(divData?.portfolio_yield ?? 0).toFixed(2)}%`],
    ['年化预估', '预计美国预扣 (10%)', 'W-8BEN', accountScope || 'ALL', Number(estUsWht.toFixed(2)), '券商自动代扣'],
    ['年化预估', '预计国内抵免后补缴 (10%)', 'CN 境外所得', accountScope || 'ALL', Number(estCnTopUp.toFixed(2)), '综合税负 20%'],
    ['年化预估', '预计税后净到手年股息', '税后净口径', accountScope || 'ALL', Number(estNetAnnual.toFixed(2)), `税后净股息率 ${estNetYield.toFixed(2)}%`],
    ['费用明细', '累计交易手续费', method.toUpperCase(), accountScope || 'ALL', Number((summary?.total_fees ?? 0).toFixed(2)), ''],
    ['费用明细', '累计融资利息支出', method.toUpperCase(), accountScope || 'ALL', Number((summary?.margin_interest ?? 0).toFixed(2)), ''],
  ];

  const received = divData?.received ?? [];
  if (received.length > 0) {
    rows.push([]);
    rows.push(['已收股息明细', '标的', '到账日', '账户', '净入账(USD)', '说明']);
    for (const r of received) {
      rows.push([
        'DIVIDEND',
        r.symbol || 'CASH',
        r.date,
        r.account_label || r.broker || '',
        Number(r.net_amount.toFixed(2)),
        r.description || '',
      ]);
    }
  }

  return '\uFEFF' + rows.map((row) => row.map(csvSafeCell).join(',')).join('\r\n');
}

export const DividendTaxBreakdownBar: React.FC<{
  data?: DividendLedgerReport;
  privacy: boolean;
  compact?: boolean;
}> = ({ data, privacy, compact = false }) => {
  if (!data) return null;
  const hasExplicitTaxFields =
    data.tax_profile !== undefined ||
    data.est_us_withholding !== undefined ||
    data.est_cn_top_up_tax !== undefined ||
    data.est_net_annual_after_tax !== undefined ||
    data.est_net_yield_pct !== undefined;
  const warnings = (data.tax_warnings ?? []).filter((w) => w.trim().length > 0);

  if (!hasExplicitTaxFields && warnings.length === 0 && (data.projected_annual ?? 0) <= 0) {
    return null;
  }

  const grossAnnual = data.projected_annual ?? 0;
  const usWht = data.est_us_withholding ?? grossAnnual * 0.1;
  const cnTopUp = data.est_cn_top_up_tax ?? grossAnnual * 0.1;
  const netAnnual =
    data.est_net_annual_after_tax ?? Math.max(0, grossAnnual - usWht - cnTopUp);
  const netYield = data.est_net_yield_pct ?? (data.portfolio_yield ?? 0) * 0.8;

  return (
    <div className="space-y-2.5" data-testid="dividend-tax-breakdown">
      <div
        className={`rounded-[var(--radius-control)] ${compact ? 'px-3 py-2.5' : 'px-3.5 py-3'} space-y-2 text-xs`}
        style={{
          backgroundColor: 'var(--surface-subtle)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[12px]" style={{ color: 'var(--text)' }}>
            <ReceiptText className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            CN NRA / W-8BEN 税后股息拆解
          </span>
          <Badge tone="accent">{formatTaxProfileLabel(data.tax_profile)}</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 num">
          <div className="inline-flex items-baseline gap-1">
            <span style={{ color: 'var(--text-muted)' }}>税前预计年股息</span>
            <span className="font-semibold" style={{ color: 'var(--text)' }}>
              {fmtMoney(grossAnnual, privacy)}
            </span>
          </div>
          <ArrowRight className="h-3 w-3 shrink-0" style={{ color: 'var(--text-faint)' }} aria-hidden="true" />
          <div className="inline-flex items-baseline gap-1">
            <span style={{ color: 'var(--text-muted)' }}>美国预扣 (10%)</span>
            <span className="font-semibold" style={{ color: 'var(--status-warning)' }}>
              -{fmtMoney(usWht, privacy)}
            </span>
          </div>
          <ArrowRight className="h-3 w-3 shrink-0" style={{ color: 'var(--text-faint)' }} aria-hidden="true" />
          <div className="inline-flex items-baseline gap-1">
            <span style={{ color: 'var(--text-muted)' }}>国内抵免后预计补缴 (10%)</span>
            <span className="font-semibold" style={{ color: 'var(--status-warning)' }}>
              -{fmtMoney(cnTopUp, privacy)}
            </span>
          </div>
          <ArrowRight className="h-3 w-3 shrink-0" style={{ color: 'var(--text-faint)' }} aria-hidden="true" />
          <div className="inline-flex items-baseline gap-1.5">
            <span style={{ color: 'var(--text-muted)' }}>税后净到手</span>
            <strong className="text-[13px] font-bold" style={{ color: 'var(--status-success)' }}>
              {fmtMoney(netAnnual, privacy)}
            </strong>
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: 'var(--status-success-soft)',
                color: 'var(--status-success)',
              }}
            >
              税后净股息率 {netYield.toFixed(2)}%
            </span>
          </div>
        </div>
      </div>

      {warnings.map((w, idx) => (
        <AlertBanner key={`${idx}-${w.slice(0, 24)}`} tone="warning" title="异常税负预警">
          {w}
        </AlertBanner>
      ))}
    </div>
  );
};
