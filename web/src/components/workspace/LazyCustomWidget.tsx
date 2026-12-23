import React, { Suspense, lazy } from 'react';
import type { StateResponse } from '../../types/api';
import type { PageKey, WidgetInstance } from '../../context/WorkspaceLayoutContext';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import { Skeleton } from '../ui/Primitives';

const CustomWidgetRendererImpl = lazy(() =>
  import('./CustomWidgets').then((m) => ({ default: m.CustomWidgetRenderer }))
);

export const LazyCustomWidget: React.FC<{
  page: PageKey;
  widget: WidgetInstance;
  state?: StateResponse;
  canTrade: boolean;
  onQuickPeek?: (symbol: string) => void;
  onOpenTrade?: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = (props) => (
  <Suspense fallback={<Skeleton className="h-44 rounded-[var(--radius-card)]" />}>
    <CustomWidgetRendererImpl {...props} />
  </Suspense>
);
