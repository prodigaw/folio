import React from 'react';
import { CalendarClock, Coins, Gauge, ShieldCheck } from 'lucide-react';
import { fmtCompactMoney, fmtMoney } from '../../utils/format';
import { Badge, Card, ProgressBar } from '../ui/Primitives';

export interface PulseCatalyst {
  date: string;
  symbol: string;
  kind: string;
  title: string;
  detail: string;
}

function calcDaysUntil(dateStr: string): number | null {
  if (!dateStr) return null;
  const target = new Date(`${dateStr.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

export const PortfolioPulseCard: React.FC<{
  title?: string;
  subtitle?: string;
  top5Pct: number;
  cashRatioPct: number;
  cash: number;
  buyingPower: number;
  monthlyDiv: number;
  annualDiv: number;
  yieldPct: number;
  weightedBeta: number | null;
  nextCatalyst?: PulseCatalyst | null;
  privacy: boolean;
  onQuickPeek?: (symbol: string) => void;
}> = React.memo(({
  title,
  subtitle,
  top5Pct,
  cashRatioPct,
  cash,
  buyingPower,
  monthlyDiv,
  annualDiv,
  yieldPct,
  weightedBeta,
  nextCatalyst,
  privacy,
  onQuickPeek,
}) => {
  const clampedTop5 = Math.max(0, Math.min(100, Number.isFinite(top5Pct) ? top5Pct : 0));
  const clampedCash = Math.max(0, Math.min(100, Number.isFinite(cashRatioPct) ? cashRatioPct : 0));
  const top5Tone =
    clampedTop5 >= 70 ? 'var(--status-warning)' : clampedTop5 >= 50 ? 'var(--accent)' : 'var(--status-success)';
  const top5Label = clampedTop5 >= 70 ? '高集中' : clampedTop5 >= 50 ? '较集中' : '均衡';
  const top5BadgeTone = clampedTop5 >= 70 ? 'warning' : clampedTop5 >= 50 ? 'accent' : 'success';
  const daysLeft = nextCatalyst ? calcDaysUntil(nextCatalyst.date) : null;
  const countdownText =
    daysLeft === null
      ? nextCatalyst?.date || ''
      : daysLeft <= 0
      ? '今日触发'
      : daysLeft === 1
      ? '明天'
      : `${daysLeft} 天后`;

  return (
    <Card
      title={title || '组合健康与现金流脉搏'}
      subtitle={subtitle || '仓位集中度 · 现金安全垫 · 预计派息 · 催化倒计时'}
      icon={<Gauge className="h-4 w-4" />}
      headerDivider
      action={
        weightedBeta !== null ? (
          <Badge tone="neutral" numeric>
            Beta {weightedBeta.toFixed(2)}
          </Badge>
        ) : undefined
      }
    >
      <div className="divide-y text-xs" style={{ borderColor: 'var(--border)' }}>
        {/* 1. Top-5 Concentration */}
        <div className="pb-3 space-y-1.5" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
              <ShieldCheck className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
              前五大仓位集中度
            </span>
            <div className="flex items-center gap-1.5 num">
              <Badge tone={top5BadgeTone}>{top5Label}</Badge>
              <strong className="text-[13.5px] font-semibold">{clampedTop5.toFixed(1)}%</strong>
            </div>
          </div>
          <ProgressBar value={Math.max(4, clampedTop5)} color={top5Tone} height="xs" />
        </div>

        {/* 2. Cash Cushion & BP */}
        <div className="py-3 space-y-1.5" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
              现金安全垫 / 购买力
            </span>
            <div className="flex items-center gap-2 num">
              <span style={{ color: 'var(--text-muted)' }}>
                BP {fmtCompactMoney(buyingPower > 0 ? buyingPower : cash, privacy)}
              </span>
              <strong className="text-[13.5px] font-semibold" style={{ color: 'var(--accent)' }}>
                {fmtCompactMoney(cash, privacy)} ({clampedCash.toFixed(1)}%)
              </strong>
            </div>
          </div>
          <ProgressBar value={Math.max(2, clampedCash)} color="var(--accent)" height="xs" />
        </div>

        {/* 3. Dividend Cashflow Pulse */}
        <div className="py-3 flex items-center justify-between gap-2" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
              <Coins className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
              预计月均 / 年化派息
            </div>
            <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              组合股息率 {yieldPct > 0 ? `${yieldPct.toFixed(2)}%` : '0.00%'}
            </div>
          </div>
          <div className="text-right num shrink-0">
            <div className="text-[14px] font-semibold" style={{ color: 'var(--accent)' }}>
              {fmtMoney(monthlyDiv, privacy)} / 月
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              年化 {fmtMoney(annualDiv, privacy)}
            </div>
          </div>
        </div>

        {/* 4. Nearest Catalyst Countdown */}
        <div className="pt-3 flex items-center justify-between gap-2.5" style={{ borderColor: 'var(--border)' }}>
          <div className="inline-flex items-center gap-1.5 font-medium shrink-0" style={{ color: 'var(--text-secondary)' }}>
            <CalendarClock className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
            最近催化
          </div>
          {nextCatalyst ? (
            <button
              type="button"
              onClick={() => onQuickPeek?.(nextCatalyst.symbol)}
              className="press row-hover inline-flex items-center gap-2 rounded-lg px-2 py-1 min-w-0 cursor-pointer"
            >
              <span className="num text-[12.5px] font-bold shrink-0">{nextCatalyst.symbol}</span>
              <span className="text-[11.5px] truncate max-w-[140px]" style={{ color: 'var(--text-muted)' }}>
                {nextCatalyst.detail || nextCatalyst.title}
              </span>
              <Badge tone="accent" numeric>
                {countdownText}
              </Badge>
            </button>
          ) : (
            <span className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
              未来 14 天暂无持仓事件
            </span>
          )}
        </div>
      </div>
    </Card>
  );
});
