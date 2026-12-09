import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Plus, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import type { AggregatedPosition, AlertChannel, AlertRuleKind } from '../../types/api';
import { fmtRelativeTime, maskMoneyInText } from '../../utils/format';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  QueryErrorPanel,
  SelectPopover,
  Skeleton,
} from '../ui/Primitives';
import {
  ALERT_CHANNEL_LABEL,
  ALERT_KIND_LABEL,
  defaultAlertThreshold,
  fmtAlertThreshold,
  parseStrictNumber,
} from './labUtils';
import { TickerBadge } from '../ui/TickerBadge';
import type { AlertsResponse } from '../../types/api';

export interface LabAlertsPanelProps {
  positions: AggregatedPosition[];
  isDemo: boolean;
  alertsData?: AlertsResponse;
  alertsLoading: boolean;
  alertsError: boolean;
  alertsErrObj: unknown;
  refetchAlerts: () => unknown;
}

export const LabAlertsPanel: React.FC<LabAlertsPanelProps> = ({
  positions,
  isDemo,
  alertsData,
  alertsLoading,
  alertsError,
  alertsErrObj,
  refetchAlerts,
}) => {
  const qc = useQueryClient();
  const { privacy, toast, confirm } = usePreferences();

  const seededInitialSymRef = useRef<string>(positions[0]?.symbol || '');
  const [newSym, setNewSym] = useState(positions[0]?.symbol || 'NVDA');
  const [newKind, setNewKind] = useState<AlertRuleKind>('PRICE_ABOVE');
  const [newThreshold, setNewThreshold] = useState(() =>
    defaultAlertThreshold('PRICE_ABOVE', positions[0]?.last_price)
  );
  const [newChannel, setNewChannel] = useState<AlertChannel>('in_app');
  const [newWebhook, setNewWebhook] = useState('');
  const [newNote, setNewNote] = useState('');
  const [addingRule, setAddingRule] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleAddAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingRule) return;
    if (isDemo) {
      toast('访客演示模式为只读，登录后可创建实时告警规则', 'info');
      return;
    }
    const isPortfolioKind = newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW';
    const cleanSym = newSym.trim().toUpperCase();
    if (!isPortfolioKind && !cleanSym) {
      toast('请输入有效的标的代码', 'warning');
      return;
    }
    const thr = parseStrictNumber(newThreshold);
    if (thr === null || thr <= 0) {
      toast('请输入大于 0 的有效告警阈值', 'warning');
      return;
    }
    setAddingRule(true);
    try {
      await api.alertSave({
        symbol: isPortfolioKind ? '' : cleanSym,
        kind: newKind,
        threshold: thr,
        channel: newChannel,
        webhook_url: newChannel === 'in_app' ? '' : newWebhook.trim(),
        note: newNote.trim(),
        enabled: true,
        cooldown_sec: 1800,
      });
      setNewNote('');
      await qc.invalidateQueries({ queryKey: ['alerts'] });
      toast('已保存告警规则并纳入后台巡检', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '保存告警失败', 'danger');
    } finally {
      setAddingRule(false);
    }
  };

  const handleDeleteAlert = async (id: string) => {
    if (isDemo) return;
    const ok = await confirm({
      title: '删除告警规则',
      message: '确认删除该风控 / 价格告警规则？删除后无法恢复。',
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok) return;
    setDeletingId(id);
    try {
      await api.alertDelete(id);
      await qc.invalidateQueries({ queryKey: ['alerts'] });
      toast('已删除告警规则', 'info');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '删除失败', 'danger');
    } finally {
      setDeletingId((cur) => (cur === id ? null : cur));
    }
  };

  const handleEvalAlerts = async () => {
    if (evaluating) return;
    if (isDemo) {
      toast('访客模式下仅展示示例规则', 'info');
      return;
    }
    setEvaluating(true);
    try {
      const res = await api.alertEvaluate();
      await qc.invalidateQueries({ queryKey: ['alerts'] });
      toast(res.count > 0 ? `已触发 ${res.count} 条告警并推送` : '所有告警规则均在安全阈值内', res.count > 0 ? 'warning' : 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '评估告警失败', 'danger');
    } finally {
      setEvaluating(false);
    }
  };

  useEffect(() => {
    if (positions.length === 0 || seededInitialSymRef.current) return;
    const first = positions[0];
    seededInitialSymRef.current = first.symbol;
    setNewSym(first.symbol);
    setNewThreshold(defaultAlertThreshold(newKind, first.last_price));
  }, [positions, newKind]);

  return (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-5">
            <Card
              icon={<Bell className="h-4 w-4" />}
              title="新建风控 / 价格告警规则"
              subtitle="支持站内 SSE 实时弹窗、Telegram、Bark 与通用 Webhook"
            >
              {isDemo && (
                <AlertBanner tone="accent" className="mb-4">
                  访客演示模式为只读沙盒，仅展示示例规则，不开放创建/删除规则或外发 Webhook 推送。
                </AlertBanner>
              )}
              <form onSubmit={(e) => void handleAddAlert(e)} className="space-y-3.5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="block space-y-1.5">
                    <span className="block text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      触发类型
                    </span>
                    <SelectPopover<AlertRuleKind>
                      fullWidth
                      size="md"
                      disabled={isDemo}
                      ariaLabel="告警触发类型"
                      value={newKind}
                      onChange={(nextKind) => {
                        setNewKind(nextKind);
                        const held = positions.find((p) => p.symbol.toUpperCase() === newSym.trim().toUpperCase());
                        setNewThreshold(defaultAlertThreshold(nextKind, held?.last_price));
                      }}
                      options={[
                        { value: 'PRICE_ABOVE', label: '股价上破 ≥ ($)' },
                        { value: 'PRICE_BELOW', label: '股价下破 ≤ ($)' },
                        { value: 'DAY_CHG_ABOVE', label: '日涨幅 ≥ (%)' },
                        { value: 'DAY_CHG_BELOW', label: '日跌幅 ≥ (%)' },
                        { value: 'DRAWDOWN_EXCEEDS', label: '组合日回撤 ≥ (%)' },
                        { value: 'MARGIN_BUFFER_BELOW', label: '保证金缓冲 ≤ (%)' },
                      ]}
                    />
                  </div>
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      标的代码
                    </span>
                    <input
                      type="text"
                      disabled={isDemo || newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW'}
                      value={newKind === 'DRAWDOWN_EXCEEDS' || newKind === 'MARGIN_BUFFER_BELOW' ? 'PORTFOLIO' : newSym}
                      onChange={(e) => {
                        const up = e.target.value.toUpperCase();
                        setNewSym(up);
                        if (newKind === 'PRICE_ABOVE' || newKind === 'PRICE_BELOW') {
                          const held = positions.find((p) => p.symbol.toUpperCase() === up.trim());
                          if (held?.last_price) setNewThreshold(defaultAlertThreshold(newKind, held.last_price));
                        }
                      }}
                      className="field uppercase mono font-semibold disabled:opacity-50"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      阈值 ($ 或 %)
                    </span>
                    <input
                      type="number"
                      step="any"
                      disabled={isDemo}
                      value={newThreshold}
                      onChange={(e) => setNewThreshold(e.target.value)}
                      className="field num font-semibold disabled:opacity-50"
                    />
                  </label>
                  <div className="block space-y-1.5">
                    <span className="block text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      推送渠道
                    </span>
                    <SelectPopover<AlertChannel>
                      fullWidth
                      size="md"
                      disabled={isDemo}
                      ariaLabel="告警推送渠道"
                      value={newChannel}
                      onChange={setNewChannel}
                      options={[
                        { value: 'in_app', label: '站内 SSE 实时提醒' },
                        { value: 'telegram', label: 'Telegram Bot Webhook' },
                        { value: 'bark', label: 'Bark iOS 推送' },
                        { value: 'webhook', label: '自定义 JSON Webhook' },
                      ]}
                    />
                  </div>
                </div>

                {newChannel !== 'in_app' && (
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      Webhook 接收 URL (仅允许公网 https://)
                    </span>
                    <input
                      type="url"
                      required
                      disabled={isDemo}
                      placeholder="https://api.day.app/your-key/ 或公网 Webhook 地址"
                      value={newWebhook}
                      onChange={(e) => setNewWebhook(e.target.value)}
                      className="field disabled:opacity-50"
                    />
                  </label>
                )}

                <label className="block space-y-1.5">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    备注说明
                  </span>
                  <input
                    type="text"
                    disabled={isDemo}
                    placeholder="例如：跌破支撑位分批建仓"
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    className="field disabled:opacity-50"
                  />
                </label>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <Button type="submit" variant="primary" size="md" loading={addingRule} disabled={isDemo || addingRule}>
                    <Plus className="h-4 w-4" /> 添加规则
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    loading={evaluating}
                    disabled={isDemo || evaluating}
                    onClick={() => void handleEvalAlerts()}
                  >
                    <RefreshCw className="h-4 w-4" /> 立即评估一次
                  </Button>
                </div>
              </form>
            </Card>
          </div>

          <div className="lg:col-span-7 space-y-4">
            <Card
              icon={<ShieldAlert className="h-4 w-4" />}
              title="生效中的告警规则"
              subtitle="后台调度器每 30 秒（盘中）自动巡检并带冷却期防轰炸"
            >
              {alertsLoading ? (
                <div className="space-y-2.5">
                  <Skeleton className="h-14" />
                  <Skeleton className="h-14" />
                </div>
              ) : alertsError ? (
                <QueryErrorPanel
                  title="无法加载告警规则"
                  message={alertsErrObj instanceof Error ? alertsErrObj.message : '接口请求异常，暂无法确认告警配置'}
                  onRetry={() => void refetchAlerts()}
                />
              ) : !alertsData?.rules?.length ? (
                <EmptyState
                  icon={<Bell className="h-6 w-6" />}
                  title="尚未配置告警规则"
                  description="可在左侧添加价格、涨跌幅、回撤或保证金安全垫告警。"
                />
              ) : (
                <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {alertsData.rules.map((r) => (
                    <li
                      key={r.id}
                      className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {r.symbol ? (
                            <Link
                              to={`/research/${encodeURIComponent(r.symbol)}`}
                              className="inline-flex items-center gap-1.5 num text-[14px] font-bold tracking-tight hover:underline"
                            >
                              <TickerBadge symbol={r.symbol} size="xs" />
                              <span>{r.symbol}</span>
                            </Link>
                          ) : (
                            <span className="num text-[14px] font-bold tracking-tight">PORTFOLIO</span>
                          )}
                          <Badge tone="accent">{ALERT_KIND_LABEL[r.kind] || r.kind}</Badge>
                          <span className="num text-[14px] font-semibold">{fmtAlertThreshold(r.kind, r.threshold)}</span>
                          <Badge tone="neutral">{ALERT_CHANNEL_LABEL[r.channel] || r.channel}</Badge>
                        </div>
                        {r.note && (
                          <div className="text-[12px] mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                            {r.note}
                          </div>
                        )}
                      </div>
                      {!isDemo && (
                        <IconButton
                          size="sm"
                          label="删除告警规则"
                          disabled={deletingId === r.id}
                          onClick={() => void handleDeleteAlert(r.id)}
                          className="disabled:opacity-40"
                          style={{ color: 'var(--status-danger)' }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </IconButton>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="最近告警触发记录">
              {alertsLoading ? (
                <div className="space-y-2.5" aria-busy="true">
                  <Skeleton className="h-12" />
                  <Skeleton className="h-12" />
                </div>
              ) : alertsError ? (
                <QueryErrorPanel
                  title="无法加载告警触发记录"
                  message={alertsErrObj instanceof Error ? alertsErrObj.message : '接口请求异常，暂无法获取历史触发记录'}
                  onRetry={() => void refetchAlerts()}
                  compact
                />
              ) : !alertsData?.events?.length ? (
                <EmptyState compact title="暂无历史触发记录" />
              ) : (
                <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {alertsData.events.slice(0, 12).map((ev) => (
                    <li
                      key={ev.id}
                      className="py-2.5 first:pt-1 last:pb-1 flex items-start justify-between gap-3"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span
                          className="mt-1.5 h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: ev.error ? 'var(--status-danger)' : 'var(--status-success)' }}
                        />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium leading-snug">
                            {privacy ? maskMoneyInText(ev.message) : ev.message}
                          </div>
                          {ev.error && (
                            <div className="text-[12px] mt-0.5" style={{ color: 'var(--status-danger)' }}>
                              推送失败: {ev.error}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="num text-[12px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {fmtRelativeTime(ev.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
  );
};
