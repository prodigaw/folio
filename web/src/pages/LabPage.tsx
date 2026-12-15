import React, { Suspense, lazy, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bell, Bot, Flame, Scale, Scissors, Sparkles } from 'lucide-react';
import { usePreferences } from '../context/PreferencesContext';
import { useAlertsQuery } from '../hooks/useAppQueries';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';
import { TaxHarvestPanel } from '../components/tax/TaxHarvestPanel';
import type { AggregatedPosition, StateResponse } from '../types/api';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { scopePortfolio } from '../utils/portfolioScope';
import { Badge, PageHeaderCard, Skeleton } from '../components/ui/Primitives';

const LabRebalancePanel = lazy(() =>
  import('../components/lab/LabRebalancePanel').then((m) => ({ default: m.LabRebalancePanel }))
);
const LabStressPanel = lazy(() =>
  import('../components/lab/LabStressPanel').then((m) => ({ default: m.LabStressPanel }))
);
const LabAlertsPanel = lazy(() =>
  import('../components/lab/LabAlertsPanel').then((m) => ({ default: m.LabAlertsPanel }))
);
const LabCopilotPanel = lazy(() =>
  import('../components/lab/LabCopilotPanel').then((m) => ({ default: m.LabCopilotPanel }))
);

type LabTab = 'harvest' | 'rebalance' | 'stress' | 'alerts' | 'copilot';
const LAB_TABS: LabTab[] = ['harvest', 'rebalance', 'stress', 'alerts', 'copilot'];

export const LabPage: React.FC<{
  state?: StateResponse;
  isDemo: boolean;
  canTrade: boolean;
  onOpenTrade: (draft?: TradeDraft) => void;
}> = ({ state, isDemo, canTrade, onOpenTrade }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { accountScope } = usePreferences();
  const { getPrefetchHandlers } = useSymbolPrefetch(Boolean(state?.portfolio), canTrade);

  const rawTab = searchParams.get('tab') as LabTab | null;
  const tab: LabTab = rawTab && LAB_TABS.includes(rawTab) ? rawTab : 'harvest';
  const setTab = (next: LabTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'harvest') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const scopedPortfolio = useMemo(() => {
    const view = scopePortfolio(state?.portfolio, { accountScope });
    return view ?? { positions: [] as AggregatedPosition[], total: 0, cash: 0 };
  }, [state?.portfolio, accountScope]);

  const positions = scopedPortfolio.positions;
  const totalAssets = scopedPortfolio.total;
  const currentCashPct = useMemo(
    () => (totalAssets > 0 ? Math.max(0, (scopedPortfolio.cash / totalAssets) * 100) : 0),
    [scopedPortfolio.cash, totalAssets]
  );

  // Preload alerts count so tab badge never jumps on click
  const {
    data: alertsData,
    isLoading: alertsLoading,
    isError: alertsError,
    error: alertsErrObj,
    refetch: refetchAlerts,
  } = useAlertsQuery(true);

  return (
    <div className="space-y-4 pb-10">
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

      {tab === 'harvest' && (
        <TaxHarvestPanel
          enabled={tab === 'harvest'}
          hasPortfolio={Boolean(state?.portfolio)}
          canTrade={canTrade}
          onOpenTrade={onOpenTrade}
        />
      )}

      <Suspense
        fallback={
          <div className="space-y-3" aria-busy="true">
            <Skeleton className="h-36 rounded-[var(--radius-card)]" />
            <Skeleton className="h-44 rounded-[var(--radius-card)]" />
          </div>
        }
      >
        {tab === 'rebalance' && (
          <LabRebalancePanel
            positions={positions}
            totalAssets={totalAssets}
            currentCashPct={currentCashPct}
            accountScope={accountScope}
            canTrade={canTrade}
            onOpenTrade={onOpenTrade}
            getPrefetchHandlers={getPrefetchHandlers}
          />
        )}

        {tab === 'stress' && <LabStressPanel accountScope={accountScope} enabled={tab === 'stress'} />}

        {tab === 'alerts' && (
          <LabAlertsPanel
            positions={positions}
            isDemo={isDemo}
            alertsData={alertsData}
            alertsLoading={alertsLoading}
            alertsError={alertsError}
            alertsErrObj={alertsErrObj}
            refetchAlerts={refetchAlerts}
          />
        )}

        {tab === 'copilot' && (
          <LabCopilotPanel positions={positions} accountScope={accountScope} enabled={tab === 'copilot'} />
        )}
      </Suspense>
    </div>
  );
};
