import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bot,
  Database,
  Download,
  FileSpreadsheet,
  Gauge,
  LogIn,
  LogOut,
  RefreshCw,
  Smartphone,
  Upload,
  UserCheck,
  Wifi,
} from 'lucide-react';
import { api, downloadEndpointFile } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import { useInvalidatePortfolio, useMetricsQuery } from '../../hooks/useAppQueries';
import type { SessionInfo, StateResponse } from '../../types/api';
import { fmtRelativeTime, maskMoneyInText } from '../../utils/format';
import { Badge, Button, Card, StatTile } from '../ui/Primitives';
import { MfaSecurityCard } from './MfaSecurityCard';
import { SETTING_ICON_TONE_STYLE as ICON_TONE_STYLE } from './SettingsAppearanceSection';

export interface SettingsSystemTabProps {
  session?: SessionInfo;
  state?: StateResponse;
  isDemo: boolean;
  sseConnected: boolean;
  busyAction: string;
  runDataOp: (name: string, fn: () => Promise<void>) => Promise<void>;
  onSync: (what?: 'full' | 'positions' | 'quotes' | 'watchlist' | 'transactions' | 'benchmarks') => Promise<void>;
  onExportCsv: () => void;
  onOpenImportCsv: () => void;
  onLogout: () => void;
}

export const SettingsSystemTab: React.FC<SettingsSystemTabProps> = ({
  session,
  state,
  isDemo,
  sseConnected,
  busyAction,
  runDataOp,
  onSync,
  onExportCsv,
  onOpenImportCsv,
  onLogout,
}) => {
  const navigate = useNavigate();
  const invalidate = useInvalidatePortfolio();
  const { privacy, toast } = usePreferences();
  const { data: metricsData } = useMetricsQuery(!isDemo);
  const [apkMeta, setApkMeta] = useState<{ version_name?: string; url?: string; size?: number; sha256?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/static/download/latest.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data === 'object') {
          setApkMeta(data as { version_name?: string; url?: string; size?: number; sha256?: string });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const androidVersion =
    typeof window !== 'undefined' && window.FolioApp?.versionName ? window.FolioApp.versionName() : null;
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches || Boolean(window.FolioApp));
  const [canInstallPwa, setCanInstallPwa] = useState<boolean>(() =>
    typeof window !== 'undefined' ? Boolean(window.__folioDeferredPrompt) : false
  );

  useEffect(() => {
    const syncPwa = () => setCanInstallPwa(Boolean(window.__folioDeferredPrompt));
    window.addEventListener('folio:pwa-ready', syncPwa);
    window.addEventListener('folio:pwa-installed', syncPwa);
    return () => {
      window.removeEventListener('folio:pwa-ready', syncPwa);
      window.removeEventListener('folio:pwa-installed', syncPwa);
    };
  }, []);

  const handleInstallPwa = async () => {
    const promptEvt = window.__folioDeferredPrompt;
    if (promptEvt) {
      await promptEvt.prompt();
      const choice = await promptEvt.userChoice;
      if (choice.outcome === 'accepted') {
        window.__folioDeferredPrompt = null;
        setCanInstallPwa(false);
        toast('已触发 Android 桌面应用安装', 'success');
      }
    } else {
      toast('请在手机 Chrome / Edge 点击右上角菜单 ⋮ → 选择「安装应用」或「添加到主屏幕」', 'info');
    }
  };

  return (
        <div className="space-y-4">
          {/* Session Identity Card */}
          <div className="hero-surface p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3.5 min-w-0">
              <span
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl"
                style={isDemo ? ICON_TONE_STYLE.info : ICON_TONE_STYLE.accent}
              >
                <UserCheck className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="eyebrow">账户会话与客户端</div>
                <div className="text-[16px] font-semibold tracking-tight mt-0.5 truncate">
                  当前身份：{isDemo ? '访客演示（双券商只读预览）' : session?.auth_enabled ? `管理员 ${session.user}` : '本地免密模式'}
                </div>
                <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  登录会话采用服务端可吊销 Session，退出登录后凭证立即失效。
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {androidVersion && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if ('caches' in window) {
                      void caches
                        .keys()
                        .then((keys) =>
                          Promise.all(keys.filter((k) => k.startsWith('folio-shell-')).map((k) => caches.delete(k)))
                        )
                        .catch(() => {});
                    }
                    window.FolioApp?.checkUpdate?.();
                  }}
                >
                  <Smartphone className="h-4 w-4" /> Android v{androidVersion} 检查更新
                </Button>
              )}
              {isDemo ? (
                <Button variant="primary" size="md" onClick={() => navigate('/login')}>
                  <LogIn className="h-4 w-4" /> 登录管理员账号
                </Button>
              ) : session?.auth_enabled ? (
                <Button variant="danger" size="md" onClick={onLogout}>
                  <LogOut className="h-4 w-4" /> 退出登录
                </Button>
              ) : null}
            </div>
          </div>

          {/* Two-Factor Authentication (TOTP MFA) */}
          <MfaSecurityCard session={session} isDemo={isDemo} />

          {/* AI Open Interface & MCP Center Quick Entry */}
          <Card
            title="AI 开放接口与 MCP 接入中心"
            subtitle="生成严格只读的 AI 访问密钥，将实时持仓、盈亏与税批接入 Claude / Cursor / ChatGPT 或一键复制持仓给任意 AI"
            icon={<Bot className="h-4 w-4" />}
            action={
              <Button variant="primary" size="sm" onClick={() => navigate('/ai')}>
                <Bot className="h-3.5 w-3.5" /> 进入 AI 开放接口
              </Button>
            }
          >
            <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <Badge tone="success">严格只读 · 禁止下单</Badge>
              <Badge tone="info">Streamable HTTP MCP</Badge>
              <Badge tone="neutral">OpenAPI 3.1</Badge>
              <Badge tone="neutral">llms.txt 自动发现</Badge>
              <span className="ml-auto text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                支持网页在线创建/吊销密钥与免代码试调
              </span>
            </div>
          </Card>

          {/* Data Sync & CSV Operations */}
          <Card
            title="数据同步与导入导出"
            subtitle="手动触发跨券商持仓校准、基准指数更新或导入导出标准 CSV"
            icon={<Database className="h-4 w-4" />}
          >
            <div className="flex flex-wrap gap-2.5">
              {!isDemo && (
                <>
                  <Button
                    variant="primary"
                    size="md"
                    loading={busyAction === 'full'}
                    onClick={() => void runDataOp('full', () => onSync('full'))}
                  >
                    <RefreshCw className="h-4 w-4" /> 全量同步
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    loading={busyAction === 'pos'}
                    onClick={() => void runDataOp('pos', () => onSync('positions'))}
                  >
                    同步持仓
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    loading={busyAction === 'quotes'}
                    onClick={() => void runDataOp('quotes', () => onSync('quotes'))}
                  >
                    刷新行情
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    loading={busyAction === 'tx'}
                    onClick={() => void runDataOp('tx', () => onSync('transactions'))}
                  >
                    同步流水
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    loading={busyAction === 'bench'}
                    onClick={() => void runDataOp('bench', () => onSync('benchmarks'))}
                  >
                    刷新基准指数
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    loading={busyAction === 'fund'}
                    onClick={() =>
                      void runDataOp('fund', async () => {
                        await api.refreshFundamentals();
                        invalidate();
                        toast('已完成基本面与 ETF 成分刷新', 'success');
                      })
                    }
                  >
                    刷新基本面
                  </Button>
                  <Button variant="soft" size="md" onClick={onOpenImportCsv}>
                    <Upload className="h-4 w-4" /> 导入券商 CSV
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    onClick={() => void downloadEndpointFile('/api/v1/import/template', 'positions_template.csv')}
                  >
                    <FileSpreadsheet className="h-4 w-4" /> CSV 模板
                  </Button>
                </>
              )}
              <Button variant="secondary" size="md" onClick={onExportCsv}>
                <Download className="h-4 w-4" /> 导出持仓 CSV
              </Button>
            </div>
          </Card>

          {/* Runtime, SSE & Telemetry */}
          <Card
            title="工作台运行态、SSE 与后台调度"
            subtitle="实时推送健康度、存储性能指标与最近系统审计事件"
            icon={<Wifi className="h-4 w-4" />}
          >
            <div className="space-y-5">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div
                  className="rounded-2xl p-3.5"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <StatTile
                    size="md"
                    label="SSE 实时通道"
                    value={sseConnected ? '已连接' : '轮询备用'}
                    valueColor={sseConnected ? 'var(--status-success)' : 'var(--text)'}
                    hint={`${state?.status?.sse_clients ?? 0} 个活跃客户端`}
                  />
                </div>
                <div
                  className="rounded-2xl p-3.5"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <StatTile
                    size="md"
                    label="行情源 / 覆盖"
                    value={state?.status?.quotes?.last_source || '—'}
                    hint={`已定价 ${state?.status?.quotes?.priced ?? 0} / ${state?.status?.quotes?.total ?? 0}`}
                  />
                </div>
                <div
                  className="rounded-2xl p-3.5"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <StatTile
                    size="md"
                    label="moomoo 自选分组"
                    value={state?.status?.moomoo?.group || '—'}
                    hint={`池内 ${state?.status?.moomoo?.present ?? 0} 项标的`}
                  />
                </div>
                <div
                  className="rounded-2xl p-3.5"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <StatTile
                    size="md"
                    label="服务端版本"
                    value={`v${state?.server?.version || '4.0.0'}`}
                    hint={state?.server?.display_tz || 'US/Eastern'}
                  />
                </div>
              </div>

              {metricsData && (
                <div
                  className="rounded-2xl p-4 space-y-3"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold flex items-center gap-2">
                      <Gauge className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                      实时遥测与存储性能 (Telemetry)
                    </span>
                    <a
                      href="/api/v1/metrics?format=prometheus"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-semibold hover:underline"
                      style={{ color: 'var(--accent)' }}
                    >
                      Prometheus /metrics ↗
                    </a>
                  </div>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <StatTile
                      size="md"
                      label="HTTP 请求 / 平均耗时"
                      value={`${metricsData.http_requests_total}`}
                      hint={`平均 ${metricsData.http_avg_latency_ms} ms`}
                    />
                    <StatTile
                      size="md"
                      label="读模型缓存命中率"
                      value={`${metricsData.portfolio_hit_rate_pct}%`}
                      valueColor="var(--status-success)"
                      hint="内存快照直出"
                    />
                    <StatTile
                      size="md"
                      label="SQLite 写入 / 均耗"
                      value={`${metricsData.sqlite_writes_total}`}
                      hint={`均耗 ${metricsData.sqlite_avg_write_ms} ms`}
                    />
                    <StatTile
                      size="md"
                      label="Go 堆内存 / 协程"
                      value={`${metricsData.heap_alloc_mb} MB`}
                      hint={`${metricsData.goroutines} Goroutines`}
                    />
                  </div>
                </div>
              )}

              <div className="space-y-2.5">
                <div className="eyebrow">最近 10 条系统审计事件</div>
                <ul
                  className="rounded-2xl overflow-hidden divide-y"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                    borderColor: 'var(--border)',
                  }}
                >
                  {(state?.events ?? []).slice(0, 10).map((ev) => (
                    <li
                      key={ev.id}
                      className="row-hover flex items-center justify-between gap-3 px-4 py-3 text-[12.5px]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Badge tone={ev.level === 'error' ? 'danger' : ev.level === 'warn' ? 'warning' : 'neutral'}>
                          {ev.category}
                        </Badge>
                        <span className="truncate">{privacy ? maskMoneyInText(ev.message) : ev.message}</span>
                      </div>
                      <span className="num shrink-0 text-xs" style={{ color: 'var(--text-muted)' }}>
                        {fmtRelativeTime(ev.ts)}
                      </span>
                    </li>
                  ))}
                  {(state?.events ?? []).length === 0 && (
                    <li className="px-4 py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                      暂无系统审计记录
                    </li>
                  )}
                </ul>
              </div>
            </div>
          </Card>

          {/* Android Zero-Maintenance Client */}
          <Card
            title="Android 免维护客户端方案 (零独立代码维护 · 随服务端自动热更新)"
            subtitle="提供原生级 PWA (WebAPK) 与超轻量纯在线 WebView 壳两种免维护形态，服务端发版后手机打开即同步最新界面"
            icon={<Smartphone className="h-4 w-4" />}
            action={
              <Badge tone={isStandalone ? 'success' : 'info'} dot>
                {androidVersion ? `Android 壳 v${androidVersion}` : isStandalone ? '已运行在独立 App 模式' : '支持一键安装'}
              </Badge>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div
                className="rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3.5"
                style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[14px] flex items-center gap-2">
                      <Smartphone className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
                      方案一：PWA 原生级桌面应用 (推荐)
                    </span>
                    <Badge tone="success">0 APK 维护</Badge>
                  </div>
                  <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    利用 Android Chrome / Edge 的 <strong>WebAPK</strong> 机制编译为独立全屏系统应用（无浏览器地址栏、独立多任务卡片、支持长按桌面图标直达「驾驶舱 / 个股投研 / 持仓 / 账本 / 雷达」），网络优先策略确保永不卡旧缓存。
                  </p>
                </div>
                <div>
                  <Button variant="primary" size="md" onClick={() => void handleInstallPwa()}>
                    <Smartphone className="h-4 w-4" />
                    {canInstallPwa ? '一键安装 Folio 到手机桌面' : '查看 PWA 安装步骤'}
                  </Button>
                </div>
              </div>

              {(() => {
                const safeApkVer =
                  apkMeta?.version_name && /^[0-9A-Za-z._-]+$/.test(apkMeta.version_name)
                    ? apkMeta.version_name
                    : '';
                const apkFileName = safeApkVer ? `folio-${safeApkVer}.apk` : 'folio-latest.apk';
                return (
              <div
                className="rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3.5"
                style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[14px] flex items-center gap-2">
                      <Download className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
                      方案二：超轻量在线 WebView 壳 APK
                    </span>
                    <Badge tone="neutral">
                      {safeApkVer ? `v${safeApkVer}` : '最新版'}
                      {apkMeta?.size ? ` · ${(apkMeta.size / 1024).toFixed(1)} KB` : ''}
                    </Badge>
                  </div>
                  <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    服务器已内置托管超轻量签名安装包{' '}
                    <code className="mono">{apkFileName}</code>
                    （内部不打包静态网页，启动直接加载线上最新工作台并支持 CSV 导入导出），安装一次后<strong>常规前端迭代无需重新编译 APK</strong>。
                  </p>
                  {apkMeta?.sha256 && (
                    <div className="mono text-[11px] break-all" style={{ color: 'var(--text-muted)' }}>
                      SHA-256: {apkMeta.sha256}
                    </div>
                  )}
                </div>
                <div>
                  <a
                    href={`/static/download/${apkFileName}`}
                    download={apkFileName}
                    className="press inline-flex items-center justify-center gap-2 h-10 px-4 rounded-xl text-sm font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--text)',
                      boxShadow: 'inset 0 0 0 1px var(--border-strong)',
                    }}
                  >
                    <Download className="h-4 w-4" /> 直接下载 {apkFileName}
                  </a>
                </div>
              </div>
                );
              })()}
            </div>
          </Card>
        </div>
  );
};
