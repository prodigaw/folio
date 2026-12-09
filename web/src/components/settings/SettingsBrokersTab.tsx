import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Activity,
  Calculator,
  Clock,
  Copy,
  ExternalLink,
  Globe,
  Layers,
  Link2,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { api } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import { useInvalidatePortfolio } from '../../hooks/useAppQueries';
import type { CostBasisMethod, HotSettings, StateResponse } from '../../types/api';
import { fmtMoney, fmtRelativeTime, maskMoneyInText } from '../../utils/format';
import { safeExternalUrl } from '../../utils/url';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  QueryErrorPanel,
  SelectPopover,
  Skeleton,
  StatTile,
  Switch,
} from '../ui/Primitives';
import { SettingRow, SettingsGroup } from './SettingsAppearanceSection';
import type { SettingsResponse } from '../../types/api';

const CADENCE_FIELDS = [
  ['poll_seconds_market', '盘中持仓轮询 (s)'],
  ['poll_seconds_offhours', '休市持仓轮询 (s)'],
  ['orders_poll_seconds', '成交轮询间隔 (s)'],
  ['quote_seconds', '行情轮询间隔 (s)'],
  ['reconcile_seconds', '自选校准间隔 (s)'],
  ['debounce_seconds', '持仓防抖 (s)'],
] as const;

type CadenceKey = (typeof CADENCE_FIELDS)[number][0];

export interface SettingsBrokersTabProps {
  state?: StateResponse;
  isDemo: boolean;
  form: HotSettings | null;
  setForm: React.Dispatch<React.SetStateAction<HotSettings | null>>;
  settingsData?: SettingsResponse;
  settingsLoading: boolean;
  settingsError: boolean;
  settingsErrObj: unknown;
  refetchSettings: () => unknown;
  saving: boolean;
  handleResetSettings: () => Promise<void>;
  busyAction: string;
  runDataOp: (name: string, fn: () => Promise<void>) => Promise<void>;
}

export const SettingsBrokersTab: React.FC<SettingsBrokersTabProps> = ({
  state,
  isDemo,
  form,
  setForm,
  settingsData,
  settingsLoading,
  settingsError,
  settingsErrObj,
  refetchSettings,
  saving,
  handleResetSettings,
  busyAction,
  runDataOp,
}) => {
  const invalidate = useInvalidatePortfolio();
  const { privacy, toast, confirm } = usePreferences();
  const flexQueryInputId = useId();
  const flexTokenInputId = useId();
  const [flexQueryId, setFlexQueryId] = useState('');
  const [flexToken, setFlexToken] = useState('');
  const [flexOpen, setFlexOpen] = useState(false);
  const [flexTestMsg, setFlexTestMsg] = useState('');
  const [schwabOAuth, setSchwabOAuth] = useState<{
    auth_url: string;
    state: string;
    redirect_uri: string;
    is_loopback_callback: boolean;
  } | null>(null);
  const [schwabCallbackInput, setSchwabCallbackInput] = useState('');
  const [cadenceDrafts, setCadenceDrafts] = useState<Partial<Record<CadenceKey, string>>>({});
  const localCadenceEditRef = useRef(false);

  useEffect(() => {
    if (localCadenceEditRef.current) {
      localCadenceEditRef.current = false;
      return;
    }
    setCadenceDrafts({});
  }, [form]);

  const trading = state?.status?.trading;

  return (
        <div className="space-y-4">
          {isDemo && (
            <AlertBanner tone="accent" icon={<ShieldCheck className="h-4 w-4" />}>
              当前处于访客演示沙盒：仅展示默认配置基线，真实券商凭证、交易通道与写操作均已完全隔离。
            </AlertBanner>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card
              title="已接入美股券商能力矩阵"
              subtitle="不同券商按官方 API 规范独立约束下单粒度"
              icon={<Link2 className="h-4 w-4" />}
            >
              <div className="space-y-3">
                {(() => {
                  const schwab = state?.status?.schwab;
                  const schwabEnabled = Boolean(schwab?.enabled);
                  const schwabMode = String(schwab?.mode || 'csv');
                  const schwabTok = (schwab?.token as Record<string, unknown> | undefined) || undefined;
                  const schwabRefreshValid = Boolean(schwabTok?.refresh_valid);
                  const schwabNeedsReauth = schwabEnabled && schwabMode === 'api' && (Boolean(schwabTok?.needs_reauth) || !schwabRefreshValid);
                  const schwabExpiringSoon = schwabEnabled && schwabMode === 'api' && schwabRefreshValid && Boolean(schwabTok?.expiring_soon);
                  const schwabDaysLeft = Number(schwabTok?.refresh_days_left || 0);
                  const schwabAccessLeft = Number(schwabTok?.access_seconds_left || 0);
                  const schwabBadgeTone = !schwabEnabled
                    ? 'neutral'
                    : schwabNeedsReauth
                    ? 'danger'
                    : schwabExpiringSoon
                    ? 'warning'
                    : 'success';
                  const schwabBadgeText = !schwabEnabled
                    ? '演示/未配'
                    : schwabNeedsReauth
                    ? '需重新授权'
                    : schwabExpiringSoon
                    ? `即将到期 (${schwabDaysLeft.toFixed(1)}天)`
                    : '在线保活';

                  return (
                    <div
                      className="rounded-2xl p-4 space-y-2.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      data-testid="schwab-broker-card"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-[14px]">Charles Schwab (嘉信理财)</div>
                        <Badge tone={schwabBadgeTone} dot>
                          {schwabBadgeText}
                        </Badge>
                      </div>
                      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        仅整股委托 · 支持 120d 流水/HIFO · WSS 实时流 · {schwabMode}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone="neutral">整股委托</Badge>
                        <Badge tone="neutral">HIFO 税批</Badge>
                        <Badge tone="info">WSS Level 1</Badge>
                      </div>

                      {!isDemo && schwabEnabled && schwabMode === 'api' && (
                        <div className="pt-1 space-y-2.5">
                          {schwabNeedsReauth ? (
                            <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--status-danger)' }}>
                              7 天刷新令牌已过期，请重新登录嘉信授权（手机/电脑网页均可直接完成）。
                            </div>
                          ) : (
                            <div className="text-[11.5px] leading-relaxed num" style={{ color: 'var(--text-muted)' }}>
                              Refresh 剩余 {schwabDaysLeft.toFixed(1)} 天 · Access 剩余 {schwabAccessLeft}s
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              variant={schwabNeedsReauth || schwabExpiringSoon ? 'primary' : 'secondary'}
                              size="sm"
                              loading={busyAction === 'schwab-oauth-start'}
                              disabled={busyAction !== '' && busyAction !== 'schwab-oauth-start'}
                              onClick={() =>
                                runDataOp('schwab-oauth-start', async () => {
                                  const res = await api.schwabOAuthStart();
                                  const safeUrl = safeExternalUrl(res.auth_url);
                                  if (!safeUrl) {
                                    toast('Schwab OAuth 授权链接协议无效，已拒绝跳转', 'danger');
                                    return;
                                  }
                                  if (!res.is_loopback_callback) {
                                    window.location.href = safeUrl;
                                    return;
                                  }
                                  setSchwabOAuth({ ...res, auth_url: safeUrl });
                                  setSchwabCallbackInput('');
                                })
                              }
                            >
                              <Link2 className="h-3.5 w-3.5" />
                              {schwabNeedsReauth ? '重新授权 Schwab' : '更新授权 Schwab'}
                            </Button>

                            {schwabRefreshValid && (
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={busyAction === 'schwab-keepalive'}
                                disabled={busyAction !== '' && busyAction !== 'schwab-keepalive'}
                                onClick={() =>
                                  runDataOp('schwab-keepalive', async () => {
                                    await api.schwabKeepalive();
                                    invalidate();
                                    toast('Charles Schwab 访问令牌已刷新', 'success');
                                  })
                                }
                              >
                                {busyAction !== 'schwab-keepalive' && <RefreshCw className="h-3.5 w-3.5" />}
                                立即保活
                              </Button>
                            )}
                          </div>

                          {schwabOAuth && (
                            <div
                              data-testid="schwab-oauth-panel"
                              className="rounded-xl p-3 space-y-2.5 anim-fade"
                              style={{
                                backgroundColor: 'var(--surface)',
                                boxShadow: 'inset 0 0 0 1px var(--border-strong)',
                              }}
                            >
                              <div className="text-xs font-semibold">两步完成嘉信 OAuth 重新授权</div>
                              <ol className="text-[11.5px] leading-relaxed space-y-1 list-decimal pl-4" style={{ color: 'var(--text-secondary)' }}>
                                <li>点击下方「打开嘉信登录页」登录账号并同意授权。</li>
                                <li>
                                  授权完成后页面会跳转到 <code className="num text-[11px]">{schwabOAuth.redirect_uri}?code=...</code>（提示无法访问属正常现象），请<strong>完整复制浏览器地址栏链接</strong>并粘贴到下方提交（授权码约 1 分钟内有效）。
                                </li>
                              </ol>

                              <div className="flex flex-wrap items-center gap-2">
                                <a
                                  href={schwabOAuth.auth_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="press inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-xs font-semibold"
                                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                  打开嘉信登录页
                                </a>
                                <Button
                                  variant="secondary"
                                  size="xs"
                                  onClick={async () => {
                                    try {
                                      await navigator.clipboard.writeText(schwabOAuth.auth_url);
                                      toast('已复制嘉信授权链接', 'success');
                                    } catch {
                                      toast('复制失败，请长按上方按钮复制链接', 'warning');
                                    }
                                  }}
                                >
                                  <Copy className="h-3.5 w-3.5" /> 复制链接
                                </Button>
                              </div>

                              <div className="space-y-2 pt-1">
                                <input
                                  type="text"
                                  value={schwabCallbackInput}
                                  onChange={(e) => setSchwabCallbackInput(e.target.value)}
                                  placeholder="粘贴回调链接 https://127.0.0.1:8443/callback?code=..."
                                  aria-label="嘉信回调链接或授权码"
                                  className="field text-xs"
                                />
                                <div className="flex items-center gap-2">
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    disabled={busyAction !== '' || !schwabCallbackInput.trim()}
                                    onClick={() =>
                                      runDataOp('schwab-oauth-complete', async () => {
                                        await api.schwabOAuthComplete(schwabCallbackInput.trim(), schwabOAuth.state);
                                        setSchwabOAuth(null);
                                        setSchwabCallbackInput('');
                                        invalidate();
                                        toast('Charles Schwab 重新授权成功，正在同步持仓与行情', 'success');
                                      })
                                    }
                                  >
                                    提交完成授权
                                  </Button>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={busyAction !== ''}
                                    onClick={() => {
                                      setSchwabOAuth(null);
                                      setSchwabCallbackInput('');
                                    }}
                                  >
                                    取消
                                  </Button>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {(() => {
                  const ibkr = state?.status?.brokers?.ibkr as Record<string, unknown> | undefined;
                  const ibkrEnabled = Boolean(ibkr?.enabled);
                  const ibkrMode = String(ibkr?.mode || 'mcp');
                  const ibkrConnected = Boolean(ibkr?.connected);
                  const ibkrFlow = String(ibkr?.flow_type || '');
                  const ibkrTok = (ibkr?.token as Record<string, unknown> | undefined) || undefined;
                  const refreshCount = Number(ibkrTok?.refresh_count || 0);
                  const accessLeft = Number(ibkrTok?.access_seconds_left || 0);
                  const lastRefAt = String(ibkrTok?.last_refreshed_at || '');
                  const keepaliveSec = Number(ibkr?.keepalive_seconds || 180);
                  const ibkrErr = String(ibkr?.error || ibkrTok?.last_error || '');
                  return (
                    <div
                      className="rounded-2xl p-4 space-y-2.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-[14px]">
                          Interactive Brokers ({ibkrMode === 'mcp' ? '盈透远程 MCP' : '盈透 Client Portal'})
                        </div>
                        <Badge
                          tone={ibkrConnected ? 'success' : ibkrEnabled ? 'warning' : 'neutral'}
                          dot
                        >
                          {ibkrConnected ? '在线保活' : ibkrEnabled ? '待授权' : '演示/未配'}
                        </Badge>
                      </div>
                      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {ibkrMode === 'mcp'
                          ? '免本地网关 · OAuth 2.1 自动续期保活 · 同步美股碎股持仓与资金'
                          : '支持美股碎股（小数股数）与按美元金额（cashQty）下单'}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone="accent">{ibkrMode === 'mcp' ? '远程 MCP (OAuth 2.1)' : 'Client Portal'}</Badge>
                        {ibkrMode === 'mcp' ? (
                          <>
                            <Badge tone="info">自动续期 ({keepaliveSec}s)</Badge>
                            {ibkrFlow && <Badge tone="neutral">{ibkrFlow}</Badge>}
                          </>
                        ) : (
                          <>
                            <Badge tone="accent">支持碎股</Badge>
                            <Badge tone="accent">按金额下单 (cashQty)</Badge>
                          </>
                        )}
                      </div>
                      {!isDemo && ibkrMode === 'mcp' && ibkrEnabled && (
                        <div className="pt-1 space-y-2">
                          {ibkrConnected && (
                            <div className="text-[11.5px] leading-relaxed num" style={{ color: 'var(--text-muted)' }}>
                              Access 剩余 {accessLeft}s · 已自动续期 {refreshCount} 次
                              {lastRefAt ? ` · 最近刷新 ${fmtRelativeTime(lastRefAt)}` : ''}
                            </div>
                          )}
                          {ibkrErr && (
                            <div className="text-[11.5px]" style={{ color: 'var(--status-danger)' }}>
                              {ibkrErr}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              variant={ibkrConnected ? 'secondary' : 'primary'}
                              size="sm"
                              loading={busyAction === 'ibkr-oauth'}
                              disabled={busyAction !== '' && busyAction !== 'ibkr-oauth'}
                              onClick={() =>
                                runDataOp('ibkr-oauth', async () => {
                                  const res = await api.ibkrOAuthStart();
                                  const safeUrl = safeExternalUrl(res.auth_url);
                                  if (!safeUrl) {
                                    toast('IBKR OAuth 授权链接协议无效，已拒绝跳转', 'danger');
                                    return;
                                  }
                                  window.location.href = safeUrl;
                                })
                              }
                            >
                              {busyAction !== 'ibkr-oauth' && <Link2 className="h-3.5 w-3.5" />}
                              {ibkrConnected ? '重新授权 IBKR' : '连接 IBKR (OAuth)'}
                            </Button>
                            {ibkrConnected && (
                              <>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  loading={busyAction === 'ibkr-keepalive'}
                                  disabled={busyAction !== '' && busyAction !== 'ibkr-keepalive'}
                                  onClick={() =>
                                    runDataOp('ibkr-keepalive', async () => {
                                      await api.ibkrKeepalive();
                                      invalidate();
                                      toast('IBKR MCP 令牌已刷新并完成保活心跳', 'success');
                                    })
                                  }
                                >
                                  {busyAction !== 'ibkr-keepalive' && <RefreshCw className="h-3.5 w-3.5" />}
                                  立即保活
                                </Button>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  loading={busyAction === 'ibkr-disconnect'}
                                  disabled={busyAction !== '' && busyAction !== 'ibkr-disconnect'}
                                  onClick={async () => {
                                    const ok = await confirm({
                                      title: '断开 IBKR MCP 授权',
                                      message: '确认撤销并清除本地加密的 IBKR OAuth 令牌？之后需要重新登录授权。',
                                      confirmLabel: '断开授权',
                                      danger: true,
                                    });
                                    if (!ok) return;
                                    await runDataOp('ibkr-disconnect', async () => {
                                      await api.ibkrOAuthDisconnect();
                                      invalidate();
                                      toast('已断开 IBKR MCP 授权', 'info');
                                    });
                                  }}
                                >
                                  <LogOut className="h-3.5 w-3.5" />
                                  断开
                                </Button>
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      {!isDemo && ibkrEnabled && (() => {
                        const flexInfo = (ibkr?.flex as Record<string, unknown> | undefined) || {};
                        const flexConfigured = Boolean(ibkr?.flex_configured || flexInfo.configured);
                        const flexSource = String(flexInfo.source || '');
                        const savedQueryId = String(flexInfo.query_id || '');
                        const tokenMasked = String(flexInfo.token_masked || '');
                        return (
                          <div
                            className="mt-2 pt-3 space-y-2.5"
                            style={{ borderTop: '1px solid var(--border)' }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-semibold">IBKR 历史账单（Flex Query）</span>
                                <Badge tone={flexConfigured ? 'success' : 'neutral'} dot>
                                  {flexConfigured
                                    ? flexSource === 'web'
                                      ? '已网页加密绑定'
                                      : '已配置文件启用'
                                    : '未绑定（可选）'}
                                </Badge>
                                {savedQueryId && (
                                  <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                    Query ID: {savedQueryId} {tokenMasked ? `· Token ${tokenMasked}` : ''}
                                  </span>
                                )}
                              </div>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  if (!flexOpen && !flexQueryId && savedQueryId) {
                                    setFlexQueryId(savedQueryId);
                                  }
                                  setFlexOpen((v) => !v);
                                }}
                              >
                                {flexOpen ? '收起配置' : flexConfigured ? '修改 / 测试' : '一键绑定'}
                              </Button>
                            </div>
                            <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                              绑定后自动补全 IBKR 历史成交、股息、预扣税与拆股记录（AES-256-GCM 加密存库，免登服务器改配置）。
                            </p>

                            {flexOpen && (
                              <div
                                className="rounded-xl p-3.5 space-y-3"
                                style={{ backgroundColor: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                              >
                                <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                                  获取步骤：登录盈透网页后台 → <strong>绩效与报告 → Flex Queries</strong> → 启用 <em>Flex Web Service</em> 复制 Token，并新建 Activity Flex Query（勾选 Trades / Cash Transactions / Corporate Actions）复制 Query ID。
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                  <div className="space-y-1">
                                    <label
                                      htmlFor={flexQueryInputId}
                                      className="text-[11.5px] font-medium"
                                      style={{ color: 'var(--text-secondary)' }}
                                    >
                                      Flex Query ID
                                    </label>
                                    <input
                                      id={flexQueryInputId}
                                      type="text"
                                      value={flexQueryId}
                                      onChange={(e) => setFlexQueryId(e.target.value)}
                                      placeholder={savedQueryId || '例如：1024888'}
                                      className="field num h-9 text-xs"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <label
                                      htmlFor={flexTokenInputId}
                                      className="text-[11.5px] font-medium"
                                      style={{ color: 'var(--text-secondary)' }}
                                    >
                                      Flex Web Service Token
                                    </label>
                                    <input
                                      id={flexTokenInputId}
                                      type="password"
                                      value={flexToken}
                                      onChange={(e) => setFlexToken(e.target.value)}
                                      placeholder={tokenMasked ? `已保存 ${tokenMasked}（留空保持不变）` : '粘贴盈透 Flex Token'}
                                      className="field num h-9 text-xs"
                                    />
                                  </div>
                                </div>
                                {flexTestMsg && (
                                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--status-info)' }}>
                                    {flexTestMsg}
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-2">
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    loading={busyAction === 'ibkr-flex-test'}
                                    disabled={busyAction !== '' && busyAction !== 'ibkr-flex-test'}
                                    onClick={() =>
                                      runDataOp('ibkr-flex-test', async () => {
                                        setFlexTestMsg('');
                                        const res = await api.ibkrFlexTest(flexToken.trim(), flexQueryId.trim());
                                        const msg = `连接成功：共拉取 ${res.total} 条记录（成交 ${res.trades} · 股息/税 ${res.dividends} · 拆股 ${res.splits}）`;
                                        setFlexTestMsg(msg);
                                        toast(msg, 'success');
                                      })
                                    }
                                  >
                                    测试连接
                                  </Button>
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    loading={busyAction === 'ibkr-flex-save'}
                                    disabled={busyAction !== '' && busyAction !== 'ibkr-flex-save'}
                                    onClick={() =>
                                      runDataOp('ibkr-flex-save', async () => {
                                        setFlexTestMsg('');
                                        await api.ibkrFlexSave(flexToken.trim(), flexQueryId.trim(), true);
                                        setFlexToken('');
                                        invalidate();
                                        toast('IBKR Flex 凭证已加密保存，并已触发历史账单同步', 'success');
                                      })
                                    }
                                  >
                                    加密保存并同步
                                  </Button>
                                  {flexConfigured && flexSource === 'web' && (
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      loading={busyAction === 'ibkr-flex-delete'}
                                      disabled={busyAction !== '' && busyAction !== 'ibkr-flex-delete'}
                                      onClick={async () => {
                                        const ok = await confirm({
                                          title: '清除 IBKR Flex 绑定',
                                          message: '确认删除网页端加密保存的 IBKR Flex Query 凭证？已同步入库的历史流水不会丢失。',
                                          confirmLabel: '确认清除',
                                          danger: true,
                                        });
                                        if (!ok) return;
                                        await runDataOp('ibkr-flex-delete', async () => {
                                          await api.ibkrFlexDelete();
                                          setFlexQueryId('');
                                          setFlexToken('');
                                          setFlexTestMsg('');
                                          invalidate();
                                          toast('已清除 IBKR Flex 绑定', 'info');
                                        });
                                      }}
                                    >
                                      解绑
                                    </Button>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  );
                })()}
              </div>
            </Card>

            <Card
              title="交易风控护栏（只读）"
              subtitle="核心风控阈值仅允许在服务端 config.yaml 或环境变量修改"
              icon={<ShieldCheck className="h-4 w-4" />}
            >
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div
                    className="rounded-2xl p-3.5"
                    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <StatTile
                      size="lg"
                      label="交易模式 / 开关"
                      value={(trading?.mode || 'disabled').toUpperCase()}
                      valueColor={trading?.can_trade ? 'var(--status-success)' : 'var(--text)'}
                      hint={trading?.can_trade ? '交易通道开放' : '默认安全关闭'}
                    />
                  </div>
                  <div
                    className="rounded-2xl p-3.5"
                    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <StatTile
                      size="lg"
                      label="单笔金额上限 / 预检令牌"
                      value={trading?.max_order_notional ? fmtMoney(trading.max_order_notional, privacy) : '不限'}
                      hint={`预检令牌 · ${trading?.require_preview ? '180s 有效' : '关闭'}`}
                    />
                  </div>
                </div>

                <AlertBanner tone="info" icon={<ShieldCheck className="h-4 w-4" />}>
                  {maskMoneyInText(trading?.reason || '现货委托需通过多层预检护栏校验', privacy)}
                </AlertBanner>
              </div>
            </Card>
          </div>

          {/* 13 Runtime Hot-Reload Settings */}
          <SettingsGroup
            title="13 项后端运行时热配置"
            description="原子校验并写入 runtime_settings，即时生效且唤醒全部调度协程"
            action={
              !isDemo && (
                <Button variant="secondary" size="sm" disabled={saving} onClick={handleResetSettings}>
                  <RotateCcw className="h-3.5 w-3.5" /> 恢复默认
                </Button>
              )
            }
          >
            {form && settingsData ? (
              <div>
                {/* Sub-section A: Provider, Tax & Watchlist Sync */}
                <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <FieldBlock label="moomoo 自选分组" icon={<Layers className="h-3.5 w-3.5" />}>
                    <input
                      list="moomoo-groups-list"
                      disabled={isDemo}
                      value={form.group}
                      onChange={(e) => setForm({ ...form, group: e.target.value })}
                      className="field disabled:opacity-50"
                    />
                    <datalist id="moomoo-groups-list">
                      {settingsData.options.moomoo_groups.map((g) => (
                        <option key={g} value={g} />
                      ))}
                    </datalist>
                  </FieldBlock>

                  <FieldBlock label="行情提供源 (Moomoo → Schwab 兜底)" icon={<Activity className="h-3.5 w-3.5" />}>
                    <SelectPopover
                      fullWidth
                      size="md"
                      disabled={isDemo}
                      ariaLabel="行情提供源"
                      value={form.quotes_provider}
                      onChange={(val) => setForm({ ...form, quotes_provider: val })}
                      options={settingsData.options.quotes_provider.map((p) => ({ value: p, label: p }))}
                    />
                  </FieldBlock>

                  <FieldBlock label="税务成本默认算法 (HIFO)" icon={<Calculator className="h-3.5 w-3.5" />}>
                    <SelectPopover<CostBasisMethod>
                      fullWidth
                      size="md"
                      disabled={isDemo}
                      ariaLabel="税务成本默认算法"
                      value={form.cost_basis_method}
                      onChange={(val) => setForm({ ...form, cost_basis_method: val })}
                      options={(settingsData.options.cost_basis_method ?? ['hifo', 'fifo', 'avg']).map((m) => ({
                        value: m as CostBasisMethod,
                        label: m === 'avg' ? '均价 (AVG)' : m.toUpperCase(),
                      }))}
                    />
                  </FieldBlock>

                  <FieldBlock label="展示时区" icon={<Globe className="h-3.5 w-3.5" />}>
                    <SelectPopover
                      fullWidth
                      size="md"
                      disabled={isDemo}
                      ariaLabel="展示时区"
                      value={form.display_timezone}
                      onChange={(val) => setForm({ ...form, display_timezone: val })}
                      options={settingsData.options.display_timezone.map((tz) => ({ value: tz, label: tz }))}
                    />
                  </FieldBlock>

                  <FieldBlock label="自选同步策略" icon={<RefreshCw className="h-3.5 w-3.5" />}>
                    <SelectPopover
                      fullWidth
                      size="md"
                      disabled={isDemo}
                      ariaLabel="自选同步策略"
                      value={form.manage_mode}
                      onChange={(val) => setForm({ ...form, manage_mode: val })}
                      options={[
                        { value: 'mirror', label: 'mirror（镜像同步）' },
                        { value: 'additive', label: 'additive（只增不删）' },
                      ]}
                    />
                  </FieldBlock>

                  <FieldBlock label="清理范围" icon={<SlidersHorizontal className="h-3.5 w-3.5" />}>
                    <SelectPopover
                      fullWidth
                      size="md"
                      disabled={isDemo}
                      ariaLabel="清理范围"
                      value={form.prune_scope}
                      onChange={(val) => setForm({ ...form, prune_scope: val })}
                      options={[
                        { value: 'ours', label: 'ours（仅清理本系统添加项）' },
                        { value: 'all', label: 'all（严格清理全部）' },
                      ]}
                    />
                  </FieldBlock>
                </div>

                {/* Sub-section B: Scheduler Cadence */}
                <div className="p-4 sm:p-5 space-y-3" style={{ borderTop: '1px solid var(--border)' }}>
                  <div className="eyebrow">后台轮询与防抖节拍 (秒)</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {CADENCE_FIELDS.map(([key, label]) => {
                      const lim = settingsData.limits[key];
                      const draftVal = cadenceDrafts[key];
                      const displayVal = draftVal !== undefined ? draftVal : String(form[key]);
                      const trimmed = displayVal.trim();
                      const isPositiveInt = /^\d+$/.test(trimmed) && Number(trimmed) > 0;
                      const outOfBounds =
                        isPositiveInt &&
                        lim !== undefined &&
                        (Number(trimmed) < lim.min || Number(trimmed) > lim.max);
                      const isInvalid = draftVal !== undefined && (!isPositiveInt || outOfBounds);
                      return (
                        <FieldBlock
                          key={key}
                          label={label}
                          hint={lim ? `${lim.min}–${lim.max}` : undefined}
                          icon={<Clock className="h-3.5 w-3.5" />}
                        >
                          <input
                            type="number"
                            inputMode="numeric"
                            step={1}
                            disabled={isDemo}
                            min={lim?.min ?? 1}
                            max={lim?.max}
                            aria-invalid={isInvalid}
                            value={displayVal}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setCadenceDrafts((prev) => ({ ...prev, [key]: raw }));
                              const clean = raw.trim();
                              if (!/^\d+$/.test(clean)) return;
                              const parsed = Number(clean);
                              if (Number.isInteger(parsed) && parsed > 0) {
                                localCadenceEditRef.current = true;
                                setForm((prev) => (prev ? { ...prev, [key]: parsed } : prev));
                              }
                            }}
                            onBlur={() => {
                              setCadenceDrafts((prev) => {
                                if (!(key in prev)) return prev;
                                const next = { ...prev };
                                delete next[key];
                                return next;
                              });
                            }}
                            className="field num disabled:opacity-50"
                            style={isInvalid ? { borderColor: 'var(--status-danger)' } : undefined}
                          />
                        </FieldBlock>
                      );
                    })}
                  </div>
                </div>

                {/* Sub-section C: Dry Run Switch */}
                <div className="border-t">
                  <SettingRow
                    icon={<ShieldCheck className="h-4 w-4" />}
                    tone="warning"
                    label="自选股同步演练 (Dry Run)"
                    desc="开启后仅计算并记录自选股增删差异，不向 moomoo 发送真实改动"
                    inlineControl
                  >
                    <Switch
                      disabled={isDemo}
                      checked={form.sync_dry_run}
                      onChange={(v) => setForm({ ...form, sync_dry_run: v })}
                      label="自选股同步演练 (Dry Run)"
                    />
                  </SettingRow>
                </div>
              </div>
            ) : settingsError ? (
              <div className="p-4">
                <QueryErrorPanel title="运行时热配置加载失败" error={settingsErrObj} onRetry={refetchSettings} compact />
              </div>
            ) : (
              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4" aria-busy={settingsLoading}>
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            )}
          </SettingsGroup>
        </div>
  );
};

/* ---------- Structured Form Field Block ---------- */
const FieldBlock: React.FC<{
  label: string;
  hint?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}> = ({ label, hint, icon, children }) => {
  const fieldId = useId();
  let assigned = false;
  const enhanced = React.Children.map(children, (ch) => {
    if (!assigned && React.isValidElement<{ id?: string }>(ch) && (ch.type === 'input' || ch.type === 'select')) {
      assigned = true;
      return React.cloneElement(ch, { id: ch.props.id ?? fieldId });
    }
    return ch;
  });

  return (
    <div className="space-y-1.5">
      <label
        htmlFor={assigned ? fieldId : undefined}
        className="flex items-center justify-between gap-2 text-xs font-medium"
        style={{ color: 'var(--text-secondary)' }}
      >
        <span className="inline-flex items-center gap-1.5 truncate">
          {icon && <span style={{ color: 'var(--text-muted)' }}>{icon}</span>}
          <span className="truncate">{label}</span>
        </span>
        {hint && (
          <span className="num text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
            {hint}
          </span>
        )}
      </label>
      {enhanced}
    </div>
  );
};
