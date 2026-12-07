import React from 'react';
import { Calendar, ExternalLink, FileText, Newspaper } from 'lucide-react';
import type { ResearchNewsResponse, SymbolDetailResponse } from '../../../types/api';
import { fmtPrice } from '../../../utils/format';
import { safeExternalUrl } from '../../../utils/url';
import { Badge, Card, EmptyState, Skeleton } from '../../ui/Primitives';

/* -------------------------------------------------------------------------- */
/*  Tab: 资讯 (Dedicated Stock News & Event Catalysts)                         */
/* -------------------------------------------------------------------------- */
export const NewsPanel: React.FC<{
  symbol: string;
  overview?: SymbolDetailResponse;
  newsData?: ResearchNewsResponse;
  newsLoading: boolean;
}> = ({ symbol, overview, newsData, newsLoading }) => {
  const fund = overview?.fund;
  const items = newsData?.items ?? [];
  const filings = newsData?.sec_filings ?? [];

  const hasCatalyst = Boolean(fund?.next_ex || fund?.last_ex || (fund?.splits && fund.splits.length > 0));

  return (
    <div className="space-y-4">
      {hasCatalyst && (
        <div
          className="rounded-2xl px-4 py-3.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs"
          style={{
            background: 'linear-gradient(90deg, var(--accent-soft), var(--surface))',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <span className="font-semibold text-[13px] flex items-center gap-1.5 shrink-0">
            <Calendar className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 近期关键日程
          </span>
          {fund?.next_ex && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>下次除息：</span>
              <strong className="font-semibold">{fund.next_ex}</strong>
              {fund.next_ps || fund.estimated_next_ps ? (
                <span className="ml-1 font-semibold" style={{ color: 'var(--accent)' }}>
                  (每股 {fmtPrice(fund.next_ps || fund.estimated_next_ps)})
                </span>
              ) : null}
            </span>
          )}
          {!fund?.next_ex && fund?.last_ex && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>最近除息：</span>
              <strong className="font-semibold">{fund.last_ex}</strong>
            </span>
          )}
          {fund?.splits && fund.splits.length > 0 && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>最近拆股：</span>
              <strong className="font-semibold">
                {fund.splits[0].ex} ({fund.splits[0].rate})
              </strong>
            </span>
          )}
        </div>
      )}

      {filings.length > 0 && (
        <Card
          title={`${symbol} SEC EDGAR 官方原始公告`}
          subtitle={`直连美国证监会 EDGAR 监管库（10-K / 10-Q / 8-K / Form 4），共 ${filings.length} 份近期文件`}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
            {filings.slice(0, 8).map((f) => {
              const safeHref = safeExternalUrl(f.url);
              const badgeTone =
                f.form.startsWith('10-K') || f.form === '20-F'
                  ? 'accent'
                  : f.form.startsWith('10-Q')
                    ? 'info'
                    : f.form === '8-K' || f.form === '6-K'
                      ? 'warning'
                      : 'neutral';
              const inner = (
                <div className="flex items-start justify-between gap-2.5 w-full">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge tone={badgeTone}>{f.form_label || f.form}</Badge>
                      <span className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                        披露 {f.filing_date}
                        {f.report_date && f.report_date !== f.filing_date ? ` · 报告期 ${f.report_date}` : ''}
                      </span>
                    </div>
                    <div
                      className="text-[12.5px] font-medium truncate group-hover:text-[var(--accent)] transition-colors"
                      style={{ color: 'var(--text)' }}
                    >
                      {f.description || f.form_label}
                    </div>
                  </div>
                  {safeHref ? (
                    <ExternalLink
                      className="h-3.5 w-3.5 shrink-0 mt-1 opacity-55 group-hover:opacity-100 transition-opacity"
                      style={{ color: 'var(--text-muted)' }}
                    />
                  ) : (
                    <FileText className="h-3.5 w-3.5 shrink-0 mt-1" style={{ color: 'var(--text-muted)' }} />
                  )}
                </div>
              );
              return safeHref ? (
                <a
                  key={f.accession_number || `${f.form}-${f.filing_date}`}
                  href={safeHref}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="group press row-hover rounded-[10px] px-2.5 py-2.5 flex items-center"
                  style={{ borderBottom: '1px solid var(--border)' }}
                >
                  {inner}
                </a>
              ) : (
                <div
                  key={f.accession_number || `${f.form}-${f.filing_date}`}
                  className="rounded-[10px] px-2.5 py-2.5 flex items-center"
                  style={{ borderBottom: '1px solid var(--border)' }}
                >
                  {inner}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Card
        title={`${symbol} 实时舆情与资讯快讯`}
        subtitle={
          items.length > 0
            ? `共 ${items.length} 条相关动态 · 来源 ${newsData?.source || '实时资讯流'}`
            : '聚合个股公告、财经快讯与媒体报道'
        }
      >
        {newsLoading ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Newspaper className="h-6 w-6" />}
            title={`暂无 ${symbol} 最新舆情资讯`}
            description="当前数据源未返回该标的近期快讯，稍后刷新或切换其他标的查看。"
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 text-xs">
            {items.slice(0, 20).map((n, i) => {
              const safeHref = safeExternalUrl(n.url);
              const content = (
                <>
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="font-semibold text-[14px] leading-snug group-hover:text-[var(--accent)] transition-colors">
                        {n.title}
                      </h3>
                      {safeHref && (
                        <ExternalLink
                          className="h-4 w-4 shrink-0 mt-0.5 opacity-50 group-hover:opacity-100 transition-opacity"
                          style={{ color: 'var(--text-muted)' }}
                        />
                      )}
                    </div>
                    {n.summary && (
                      <p
                        className="mt-2 text-[12.5px] leading-relaxed line-clamp-3"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {n.summary}
                      </p>
                    )}
                  </div>
                  <div
                    className="mt-3 pt-2.5 flex items-center justify-between text-xs"
                    style={{ color: 'var(--text-muted)', borderTop: '1px solid var(--border)' }}
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Newspaper className="h-3.5 w-3.5" /> {n.source || '财经快讯'}
                    </span>
                    <span className="num">{n.time}</span>
                  </div>
                </>
              );
              return safeHref ? (
                <a
                  key={n.id || i}
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="press group flex flex-col justify-between rounded-[10px] px-2.5 py-3 transition-colors hover:bg-[var(--surface-hover)]"
                  style={{ borderBottom: '1px solid var(--border)' }}
                >
                  {content}
                </a>
              ) : (
                <div
                  key={n.id || i}
                  className="group flex flex-col justify-between rounded-[10px] px-2.5 py-3"
                  style={{ borderBottom: '1px solid var(--border)' }}
                >
                  {content}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
};
