import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ClipboardList, ShieldAlert } from 'lucide-react';
import type { WidgetInstance } from '../../context/WorkspaceLayoutContext';
import type { StateResponse, TradeOrder } from '../../types/api';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import type { useSymbolPrefetch } from '../../hooks/useSymbolPrefetch';
import { fmtDateTime, fmtMoney, fmtPrice, fmtQty, maskMoneyInText } from '../../utils/format';
import { resolveTimezoneLabel } from '../charts/klineUtils';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  QueryErrorPanel,
  SegmentedControl,
  SelectPopover,
  Skeleton,
} from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';

export interface PortfolioOrdersWidgetProps {
  widget: WidgetInstance;
  state?: StateResponse;
  canTrade: boolean;
  privacy: boolean;
  orderStatus: 'ALL' | 'ACTIVE' | 'FILLED' | 'CLOSED';
  setOrderStatus: (val: 'ALL' | 'ACTIVE' | 'FILLED' | 'CLOSED') => void;
  orderDays: number;
  setOrderDays: (val: number) => void;
  ordersData?: { mode?: string; orders?: TradeOrder[] };
  ordersLoading: boolean;
  ordersError: boolean;
  ordersErrObj: unknown;
  refetchOrders: () => unknown;
  filteredOrders: TradeOrder[];
  cancelingId: string;
  handleCancelOrder: (o: TradeOrder) => Promise<void>;
  onOpenTrade: (draft?: TradeDraft) => void;
  getPrefetchHandlers: ReturnType<typeof useSymbolPrefetch>['getPrefetchHandlers'];
}

export const PortfolioOrdersWidget: React.FC<PortfolioOrdersWidgetProps> = ({
  widget,
  state,
  canTrade,
  privacy,
  orderStatus,
  setOrderStatus,
  orderDays,
  setOrderDays,
  ordersData,
  ordersLoading,
  ordersError,
  ordersErrObj,
  refetchOrders,
  filteredOrders,
  cancelingId,
  handleCancelOrder,
  onOpenTrade,
  getPrefetchHandlers,
}) => {
  const navigate = useNavigate();
  const displayTz = state?.server?.display_tz || state?.status?.display_tz || 'Asia/Shanghai';

  const resolveFilledTime = (o: TradeOrder): string | undefined => {
    const explicit = o.filled_time?.trim();
    if (explicit) return explicit;
    if (o.status === 'FILLED' && o.close_time?.trim()) return o.close_time.trim();
    return undefined;
  };

  const renderOrderStatusBadge = (o: TradeOrder) => {
    if (o.status === 'FILLED') return <Badge tone="success" dot>{o.status_label}</Badge>;
    if (o.status === 'REJECTED') return <Badge tone="danger" dot>{o.status_label}</Badge>;
    if (['CANCELED', 'REPLACED', 'EXPIRED'].includes(o.status)) return <Badge tone="neutral">{o.status_label}</Badge>;
    return <Badge tone="info" dot>{o.status_label}</Badge>;
  };

  return (
          <Card
            icon={<ClipboardList className="h-4 w-4" />}
            title={widget.title || '活动与历史委托工作台'}
            subtitle={
              widget.subtitle ||
              (canTrade
                ? `当前模式：${ordersData?.mode || state?.status?.trading?.mode} · 时区：${resolveTimezoneLabel(displayTz)}`
                : '当前未启用交易权限')
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl<'ALL' | 'ACTIVE' | 'FILLED' | 'CLOSED'>
                  size="sm"
                  value={orderStatus}
                  onChange={setOrderStatus}
                  options={[
                    { value: 'ALL', label: '全部' },
                    { value: 'ACTIVE', label: '活动中' },
                    { value: 'FILLED', label: '已成交' },
                    { value: 'CLOSED', label: '已结束' },
                  ]}
                />
                <SelectPopover<string>
                  ariaLabel="委托时间窗口"
                  size="sm"
                  align="right"
                  popoverMinWidth={136}
                  value={String(orderDays)}
                  onChange={(v) => setOrderDays(Number(v))}
                  options={[
                    { value: '7', label: '近 7 天' },
                    { value: '14', label: '近 14 天' },
                    { value: '30', label: '近 30 天' },
                    { value: '60', label: '近 60 天' },
                  ]}
                />
              </div>
            }
          >
            {!canTrade ? (
              <EmptyState
                icon={<ShieldAlert className="h-6 w-6" />}
                title="交易工作台未激活"
                description={maskMoneyInText(
                  state?.status?.trading?.reason || '请以管理员身份运行 --mock 或开启 trading.enabled 后管理多券商委托',
                  privacy
                )}
              />
            ) : ordersError && !ordersData ? (
              <QueryErrorPanel title="委托记录加载失败" error={ordersErrObj} onRetry={refetchOrders} />
            ) : ordersLoading ? (
              <Skeleton className="h-48" />
            ) : filteredOrders.length === 0 ? (
              <EmptyState
                title="暂无符合条件的委托"
                description="点击右上角「新建美股/碎股委托」下单，或切换筛选窗口"
                action={
                  <Button variant="primary" size="md" onClick={() => onOpenTrade()}>
                    立即下单
                  </Button>
                }
              />
            ) : (
              <>
                {/* Desktop Orders Table */}
                <div className="hidden md:block overflow-x-auto max-h-[460px] overflow-y-auto">
                  <table className="w-full dense-table text-left">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th>委托编号 / 券商</th>
                        <th>标的 / 方向</th>
                        <th>类型 / 计量</th>
                        <th className="text-right">委托数量 / 金额</th>
                        <th className="text-right">价格</th>
                        <th>状态</th>
                        <th className="whitespace-nowrap">提交时间</th>
                        <th className="whitespace-nowrap">成交时间</th>
                        <th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredOrders.map((o) => {
                        const filledTime = resolveFilledTime(o);
                        const closedHint =
                          !filledTime && o.close_time
                            ? `结束时间：${fmtDateTime(o.close_time, displayTz)}`
                            : o.status === 'PARTIALLY_FILLED' && filledTime
                              ? '最近部分成交时间'
                              : undefined;
                        return (
                        <tr key={o.order_id}>
                          <td>
                            <div className="num font-semibold">{o.order_id}</div>
                            <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {o.account} · {o.broker?.toUpperCase() || 'SCHWAB'}
                            </div>
                          </td>
                          <td>
                            <div className="flex items-center gap-2">
                              <TickerBadge symbol={o.symbol} size="xs" />
                              <Badge tone={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</Badge>
                              <button
                                type="button"
                                {...getPrefetchHandlers(o.symbol)}
                                onClick={() => navigate(`/research/${encodeURIComponent(o.symbol)}`)}
                                className="num font-bold text-[13.5px] cursor-pointer hover:underline"
                              >
                                {o.symbol}
                              </button>
                            </div>
                          </td>
                          <td className="text-xs">
                            <span className="font-medium">{o.order_type}</span>
                            <Badge tone="neutral" className="ml-1.5">
                              {o.order_mode === 'DOLLARS' ? '按金额' : '按股数'}
                            </Badge>
                          </td>
                          <td className="num text-right font-semibold">
                            {o.order_mode === 'DOLLARS' && o.cash_amount
                              ? fmtMoney(o.cash_amount, privacy)
                              : `${fmtQty(o.quantity, privacy)} 股`}
                          </td>
                          <td className="num text-right font-medium">
                            {o.price ? fmtPrice(o.price) : o.stop_price ? `触发 ${fmtPrice(o.stop_price)}` : '市价'}
                          </td>
                          <td>{renderOrderStatusBadge(o)}</td>
                          <td
                            className="num text-xs whitespace-nowrap"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {fmtDateTime(o.entered_time, displayTz)}
                          </td>
                          <td
                            className="num text-xs whitespace-nowrap"
                            style={{ color: filledTime ? 'var(--text)' : 'var(--text-muted)' }}
                            title={closedHint}
                          >
                            {filledTime ? fmtDateTime(filledTime, displayTz) : '—'}
                          </td>
                          <td className="text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {o.editable && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  className="rounded-full"
                                  onClick={() =>
                                    onOpenTrade({
                                      symbol: o.symbol,
                                      side: o.side,
                                      account_hash: o.account_id,
                                      order_type: o.order_type,
                                      order_mode: o.order_mode,
                                      quantity: o.quantity,
                                      cash_amount: o.cash_amount ?? undefined,
                                      price: o.price ?? undefined,
                                      stop_price: o.stop_price ?? undefined,
                                      session: o.session,
                                      duration: o.duration,
                                      replace_order_id: o.order_id,
                                    })
                                  }
                                >
                                  改单
                                </Button>
                              )}
                              {o.cancelable && (
                                <Button
                                  variant="danger"
                                  size="sm"
                                  className="rounded-full"
                                  loading={cancelingId === o.order_id}
                                  onClick={() => void handleCancelOrder(o)}
                                >
                                  撤单
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Orders Editorial Hairline List */}
                <div className="md:hidden divide-y border-t -mx-2">
                  {filteredOrders.map((o) => {
                    const filledTime = resolveFilledTime(o);
                    return (
                    <div key={o.order_id} className="px-2.5 py-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TickerBadge symbol={o.symbol} size="sm" />
                          <div className="space-y-0.5 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge tone={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</Badge>
                              <button
                                type="button"
                                {...getPrefetchHandlers(o.symbol)}
                                onClick={() => navigate(`/research/${encodeURIComponent(o.symbol)}`)}
                                className="num text-[14.5px] font-bold cursor-pointer hover:underline"
                              >
                                {o.symbol}
                              </button>
                              <Badge tone="neutral">{o.order_mode === 'DOLLARS' ? '按金额' : '按股数'}</Badge>
                            </div>
                            <div className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                              #{o.order_id} · {o.account} ({o.broker?.toUpperCase() || 'SCHWAB'})
                            </div>
                          </div>
                        </div>
                        {renderOrderStatusBadge(o)}
                      </div>

                      <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            委托类型
                          </div>
                          <div className="font-semibold mt-0.5">{o.order_type}</div>
                        </div>
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            数量 / 金额
                          </div>
                          <div className="num font-semibold mt-0.5">
                            {o.order_mode === 'DOLLARS' && o.cash_amount
                              ? fmtMoney(o.cash_amount, privacy)
                              : `${fmtQty(o.quantity, privacy)} 股`}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            委托价格
                          </div>
                          <div className="num font-semibold mt-0.5">
                            {o.price ? fmtPrice(o.price) : o.stop_price ? `触发 ${fmtPrice(o.stop_price)}` : '市价'}
                          </div>
                        </div>
                      </div>

                      <div
                        className="grid grid-cols-2 gap-2 pt-2 text-xs"
                        style={{ borderTop: '1px solid var(--border)' }}
                      >
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            提交时间
                          </div>
                          <div className="num font-medium mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                            {fmtDateTime(o.entered_time, displayTz)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            成交时间
                          </div>
                          <div
                            className="num font-medium mt-0.5"
                            style={{ color: filledTime ? 'var(--text)' : 'var(--text-muted)' }}
                          >
                            {filledTime ? fmtDateTime(filledTime, displayTz) : '—'}
                          </div>
                        </div>
                      </div>

                      {(o.editable || o.cancelable) && (
                        <div className="flex items-center justify-end gap-2 pt-0.5">
                          {o.editable && (
                            <Button
                              variant="secondary"
                              size="sm"
                              className="h-8 px-3.5 rounded-full"
                              onClick={() =>
                                onOpenTrade({
                                  symbol: o.symbol,
                                  side: o.side,
                                  account_hash: o.account_id,
                                  order_type: o.order_type,
                                  order_mode: o.order_mode,
                                  quantity: o.quantity,
                                  cash_amount: o.cash_amount ?? undefined,
                                  price: o.price ?? undefined,
                                  stop_price: o.stop_price ?? undefined,
                                  session: o.session,
                                  duration: o.duration,
                                  replace_order_id: o.order_id,
                                })
                              }
                            >
                              改单
                            </Button>
                          )}
                          {o.cancelable && (
                            <Button
                              variant="danger"
                              size="sm"
                              className="h-8 px-3.5 rounded-full"
                              loading={cancelingId === o.order_id}
                              onClick={() => void handleCancelOrder(o)}
                            >
                              撤单
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                    );
                  })}
                </div>
              </>
            )}
          </Card>
  );
};
