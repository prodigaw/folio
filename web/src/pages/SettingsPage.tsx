import React, { useEffect, useId, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Bot,
  Calculator,
  CandlestickChart,
  Clock,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  EyeOff,
  FileSpreadsheet,
  Gauge,
  Globe,
  Layers,
  LayoutGrid,
  Link2,
  LogIn,
  LogOut,
  Maximize2,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Timer,
  TrendingUp,
  Type,
  Upload,
  UserCheck,
  Wifi,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, downloadEndpointFile } from '../api/client';
import {
  usePreferences,
  type AccentPreset,
  type BenchmarkSymbol,
  type KlineRange,
  type SubIndicator,
  type ThemeMode,
  type UpDownMode,
} from '../context/PreferencesContext';
import {
  useWorkspaceLayout,
  type CanvasWidthMode,
  type DensityMode,
  type FontScaleMode,
} from '../context/WorkspaceLayoutContext';
import { useInvalidatePortfolio, useMetricsQuery, useSettingsQuery } from '../hooks/useAppQueries';
import type { CostBasisMethod, HotSettings, SessionInfo, StateResponse } from '../types/api';
import { fmtMoney, fmtRelativeTime, maskMoneyInText } from '../utils/format';
import { safeExternalUrl } from '../utils/url';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  PageHeaderCard,
  QueryErrorPanel,
  SectionHeader,
  SegmentedControl,
  Skeleton,
  StatTile,
  Switch,
} from '../components/ui/Primitives';
import { ChartIndicatorModal, countActiveKlineIndicators } from '../components/charts/ChartIndicatorModal';
import { MfaSecurityCard } from '../components/settings/MfaSecurityCard';
import { CopyAiMarkdownButton } from '../components/ui/CopyAiMarkdownButton';

type SettingsTab = 'prefs' | 'brokers' | 'system';
const SETTINGS_TABS: SettingsTab[] = ['prefs', 'brokers', 'system'];

type IconTone = 'accent' | 'info' | 'success' | 'warning' | 'danger' | 'neutral';

const ICON_TONE_STYLE: Record<IconTone, React.CSSProperties> = {
  accent: { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' },
  info: { backgroundColor: 'var(--status-info-soft)', color: 'var(--status-info)' },
  success: { backgroundColor: 'var(--status-success-soft)', color: 'var(--status-success)' },
  warning: { backgroundColor: 'var(--status-warning-soft)', color: 'var(--status-warning)' },
  danger: { backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' },
  neutral: { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' },
};

export const SettingsPage: React.FC<{
  session?: SessionInfo;
  state?: StateResponse;
  isDemo: boolean;
  sseConnected: boolean;
  onSync: (what?: 'full' | 'positions' | 'quotes' | 'watchlist' | 'transactions' | 'benchmarks') => Promise<void>;
  onExportCsv: () => void;
  onOpenImportCsv: () => void;
  onLogout: () => void;
}> = ({ session, state, isDemo, sseConnected, onSync, onExportCsv, onOpenImportCsv, onLogout }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const invalidate = useInvalidatePortfolio();
  const {
    theme,
    setTheme,
    accentPreset,
    setAccentPreset,
    editorialSerif,
    setEditorialSerif,
    updown,
    setUpdown,
    privacy,
    setPrivacy,
    refreshSec,
    setRefreshSec,
    klineRange,
    setKlineRange,
    klineRememberZoom,
    setKlineRememberZoom,
    klineZoomScales,
    resetKlineZoomScales,
    subInd,
    setSubInd,
    subInd2,
    klineSettings,
    benchmark,
    setBenchmark,
    ledgerMethod,
    setLedgerMethod,
    toast,
    confirm,
  } = usePreferences();
  const { layout, updateAppearance, setEditMode, openFeatureManager } = useWorkspaceLayout();

  const rawTab = searchParams.get('tab') as SettingsTab | null;
  const tab: SettingsTab = rawTab && SETTINGS_TABS.includes(rawTab) ? rawTab : 'prefs';
  const setTab = (next: SettingsTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'prefs') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };
  const {
    data: settingsData,
    isLoading: settingsLoading,
    isError: settingsError,
    error: settingsErrObj,
    refetch: refetchSettings,
  } = useSettingsQuery(true);
  const { data: metricsData } = useMetricsQuery(tab === 'system' && !isDemo);
  const flexQueryInputId = useId();
  const flexTokenInputId = useId();
  const [form, setForm] = useState<HotSettings | null>(null);
  const lastSyncedSettingsRef = useRef<string>('');
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);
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
  const [apkMeta, setApkMeta] = useState<{ version_name?: string; url?: string; size?: number; sha256?: string } | null>(null);

  useEffect(() => {
    if (tab !== 'system') return;
    let cancelled = false;
    fetch('/static/download/latest.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data === 'object') {
          setApkMeta(data as { version_name?: string; url?: string; size?: number });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tab]);

  useEffect(() => {
    if (!settingsData?.values) return;
    const nextJson = JSON.stringify(settingsData.values);
    setForm((prev) => {
      if (prev && lastSyncedSettingsRef.current && JSON.stringify(prev) !== lastSyncedSettingsRef.current) {
        return prev;
      }
      lastSyncedSettingsRef.current = nextJson;
      return settingsData.values;
    });
  }, [settingsData]);

  useEffect(() => {
    const ibkrState = searchParams.get('ibkr_oauth');
    const schwabState = searchParams.get('schwab_oauth');
    if (!ibkrState && !schwabState) return;
    const msg = searchParams.get('msg') || '';
    if (ibkrState) {
      if (ibkrState === 'ok') {
        toast('IBKR MCP OAuth 授权成功，已开启自动保活并触发持仓同步', 'success');
        invalidate();
      } else {
        toast(`IBKR OAuth 授权失败${msg ? `：${msg}` : ''}`, 'danger');
      }
    }
    if (schwabState) {
      if (schwabState === 'ok') {
        toast('Charles Schwab OAuth 授权成功，已更新 7 天加密令牌并触发同步', 'success');
        invalidate();
      } else {
        toast(`Schwab OAuth 授权失败${msg ? `：${msg}` : ''}`, 'danger');
      }
    }
    const next = new URLSearchParams(searchParams);
    next.delete('ibkr_oauth');
    next.delete('schwab_oauth');
    next.delete('msg');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, toast, invalidate]);

  const isDirty = Boolean(
    form && settingsData?.values && JSON.stringify(form) !== JSON.stringify(settingsData.values)
  );

  const handleSaveSettings = async () => {
    if (!form || isDemo) return;
    setSaving(true);
    try {
      await api.updateSettings(form);
      setLedgerMethod(form.cost_basis_method);
      lastSyncedSettingsRef.current = JSON.stringify(form);
      await qc.invalidateQueries({ queryKey: ['settings'] });
      invalidate();
      toast('热配置已保存并唤醒后台调度协程', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '保存设置失败', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const handleResetSettings = async () => {
    const ok = await confirm({
      title: '恢复默认配置',
      message: '确认清除数据库中的运行时覆写，将全部 13 项热配置恢复至启动基线？',
      confirmLabel: '恢复默认',
      danger: true,
    });
    if (!ok) return;
    setSaving(true);
    try {
      const res = await api.resetSettings();
      setForm(res.values);
      setLedgerMethod(res.values.cost_basis_method);
      await qc.invalidateQueries({ queryKey: ['settings'] });
      invalidate();
      toast('已恢复默认配置基线', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '重置失败', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const runDataOp = async (name: string, fn: () => Promise<void>) => {
    setBusyAction(name);
    try {
      await fn();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '操作失败', 'danger');
    } finally {
      setBusyAction('');
    }
  };

  const trading = state?.status?.trading;
  const androidVersion = typeof window !== 'undefined' && window.FolioApp?.versionName ? window.FolioApp.versionName() : null;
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

  const healthTone =
    state?.status?.health === 'healthy'
      ? 'success'
      : state?.status?.health === 'error'
      ? 'danger'
      : 'warning';

  return (
    <div className="space-y-4 pb-12">
      <PageHeaderCard<SettingsTab>
        title="系统与工作台设置"
        subtitle="管理外观配色、分析默认参数、多券商热配置与本地数据维护"
        badge={
          <Badge tone={healthTone} dot className="max-w-full">
            <span className="truncate">{state?.status?.health_reason || '运行中'}</span>
          </Badge>
        }
        metrics={[
          {
            label: '当前身份',
            value: isDemo ? '公开演示' : session?.auth_enabled ? session.user || '管理员' : '本地免密',
            tone: isDemo ? 'default' : 'accent',
          },
          {
            label: '默认税批算法',
            value: (form?.cost_basis_method ?? ledgerMethod).toUpperCase(),
          },
          {
            label: '实时推送',
            value: sseConnected ? 'SSE 在线' : '轮询兜底',
          },
          {
            label: '服务端版本',
            value: `v${state?.server?.version || '4.0.0'}`,
          },
        ]}
        activeTab={tab}
        onTabChange={setTab}
        tabAriaLabel="设置分组切换"
        tabs={[
          { value: 'prefs', label: '工作台偏好', icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
          {
            value: 'brokers',
            label: '券商与热配置',
            icon: <Link2 className="h-3.5 w-3.5" />,
            badge: isDirty ? '未保存' : undefined,
            badgeTone: 'accent',
          },
          { value: 'system', label: '系统与数据', icon: <Cpu className="h-3.5 w-3.5" /> },
        ]}
      />

      <div className="space-y-4">
      {/* ==================== Tab 1: Local Workstation Preferences ==================== */}
      {tab === 'prefs' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <SettingsGroup
              title="外观与市场配色"
              description="行情涨跌色与系统成功/危险提示完全解耦"
            >
              <SettingRow
                icon={<Palette className="h-4 w-4" />}
                tone="accent"
                label="界面主题"
                desc="浅色暖纸 / 深色曜石 / 跟随系统"
              >
                <SegmentedControl<ThemeMode>
                  size="xs"
                  value={theme}
                  onChange={setTheme}
                  options={[
                    { value: 'light', label: '浅色' },
                    { value: 'dark', label: '深色' },
                    { value: 'system', label: '跟随系统' },
                  ]}
                />
              </SettingRow>

              <SettingRow
                icon={<TrendingUp className="h-4 w-4" />}
                tone="success"
                label="涨跌色彩方案"
                desc="仅切换行情涨跌色，不影响撤单/风控告警颜色"
              >
                <SegmentedControl<UpDownMode>
                  size="xs"
                  value={updown}
                  onChange={setUpdown}
                  options={[
                    { value: 'us', label: '美股 (绿涨红跌)' },
                    { value: 'cn', label: 'A 股 (红涨绿跌)' },
                  ]}
                />
              </SettingRow>

              <SettingRow
                icon={<Palette className="h-4 w-4" />}
                tone="accent"
                label="Meridian 强调色"
                desc="自定义焦点高亮色，与行情涨跌色与系统告警完全隔离"
              >
                <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="界面强调色">
                  {(
                    [
                      { id: 'bronze', label: '古铜金', swatch: '#8a5d24' },
                      { id: 'obsidian', label: '炭墨', swatch: '#3f3b36' },
                      { id: 'cobalt', label: '钴蓝', swatch: '#2457a6' },
                      { id: 'emerald', label: '翡翠', swatch: '#0f766e' },
                    ] as Array<{ id: AccentPreset; label: string; swatch: string }>
                  ).map((preset) => {
                    const active = accentPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setAccentPreset(preset.id)}
                        className="press inline-flex items-center gap-1.5 h-7 rounded-[8px] px-2.5 text-[11.5px] font-semibold cursor-pointer transition-colors"
                        style={
                          active
                            ? {
                                backgroundColor: 'var(--surface-raised)',
                                color: 'var(--text)',
                                boxShadow: 'inset 0 0 0 1.5px var(--accent)',
                              }
                            : {
                                backgroundColor: 'var(--surface-subtle)',
                                color: 'var(--text-secondary)',
                                boxShadow: 'inset 0 0 0 1px var(--border)',
                              }
                        }
                      >
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: preset.swatch }}
                        />
                        <span>{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </SettingRow>

              <SettingRow
                icon={<Type className="h-4 w-4" />}
                tone="neutral"
                label="私人银行衬线标题"
                desc="使用 Instrument Serif 修饰页面标题与品牌字标，数据数字保持等宽清晰"
                inlineControl
              >
                <Switch checked={editorialSerif} onChange={setEditorialSerif} label="私人银行衬线标题" />
              </SettingRow>

              <SettingRow
                icon={<EyeOff className="h-4 w-4" />}
                tone="info"
                label="隐私金额遮罩"
                desc="隐藏净资产、现金、已实现盈亏与成本价参考线"
                inlineControl
              >
                <Switch checked={privacy} onChange={setPrivacy} label="隐私金额遮罩" />
              </SettingRow>
            </SettingsGroup>

            <SettingsGroup
              title="分析与图表默认参数"
              description="驾驶舱曲线、税批账本与 K 线看盘默认偏好"
            >
              <SettingRow
                icon={<BarChart3 className="h-4 w-4" />}
                tone="accent"
                label="默认净值对比基准"
                desc="驾驶舱净值曲线默认对比指数"
              >
                <SegmentedControl<BenchmarkSymbol>
                  size="xs"
                  value={benchmark}
                  onChange={setBenchmark}
                  options={[
                    { value: '', label: '绝对净值' },
                    { value: 'SPY', label: 'SPY' },
                    { value: 'QQQ', label: 'QQQ' },
                  ]}
                />
              </SettingRow>

              <SettingRow
                icon={<Calculator className="h-4 w-4" />}
                tone="info"
                label="前端账本税批视图默认算法"
                desc="高成本优先 HIFO 默认最小化实现税负"
              >
                <SegmentedControl<CostBasisMethod>
                  size="xs"
                  value={ledgerMethod}
                  onChange={setLedgerMethod}
                  options={[
                    { value: 'hifo', label: 'HIFO' },
                    { value: 'fifo', label: 'FIFO' },
                    { value: 'avg', label: '均价' },
                  ]}
                />
              </SettingRow>

              <SettingRow
                icon={<Timer className="h-4 w-4" />}
                tone="warning"
                label="轮询兜底间隔"
                desc="当 SSE 断开时的自动静默刷新周期"
              >
                <SegmentedControl
                  size="xs"
                  value={String(refreshSec)}
                  onChange={(v) => setRefreshSec(Number(v))}
                  options={[
                    { value: '5', label: '5s' },
                    { value: '10', label: '10s' },
                    { value: '30', label: '30s' },
                    { value: '60', label: '60s' },
                  ]}
                />
              </SettingRow>

              <SettingRow
                icon={<CandlestickChart className="h-4 w-4" />}
                tone="success"
                label="K 线默认周期 / 副图 / 指标管理"
                stackControl
              >
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <SegmentedControl<KlineRange>
                    size="xs"
                    value={klineRange}
                    onChange={setKlineRange}
                    options={[
                      { value: 'intraday', label: '分时' },
                      { value: 'day', label: '日' },
                      { value: 'week', label: '周' },
                      { value: 'month', label: '月' },
                      { value: 'quarter', label: '季' },
                      { value: 'year', label: '年' },
                      { value: '1m', label: '1分' },
                      { value: '5m', label: '5分' },
                      { value: '15m', label: '15分' },
                      { value: '30m', label: '30分' },
                      { value: '60m', label: '60分' },
                    ]}
                  />
                  <SegmentedControl<SubIndicator>
                    size="xs"
                    value={subInd}
                    onChange={setSubInd}
                    options={[
                      { value: 'none', label: '无' },
                      { value: 'macd', label: 'MACD' },
                      { value: 'rsi', label: 'RSI' },
                      { value: 'kdj', label: 'KDJ' },
                      { value: 'atr', label: 'ATR' },
                    ]}
                  />
                  <Button variant="secondary" size="xs" onClick={() => setIndicatorModalOpen(true)}>
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    管理全部指标与成本线 ({countActiveKlineIndicators(klineSettings, subInd, subInd2)})
                  </Button>
                </div>
              </SettingRow>
              <SettingRow
                icon={<Maximize2 className="h-4 w-4" />}
                tone="accent"
                label="自动保留上次图表缩放比例"
                desc="按周期（如日线、周线、分时）自动记忆上次缩放比例，切换标的和刷新后自动还原"
                inlineControl
              >
                <div className="flex items-center gap-2.5">
                  {Object.keys(klineZoomScales).length > 0 && (
                    <Button variant="ghost" size="xs" onClick={resetKlineZoomScales}>
                      <RotateCcw className="h-3 w-3" />
                      重置缩放 ({Object.keys(klineZoomScales).length})
                    </Button>
                  )}
                  <Switch
                    checked={klineRememberZoom}
                    onChange={setKlineRememberZoom}
                    label="自动保留上次图表缩放比例"
                  />
                </div>
              </SettingRow>
              <ChartIndicatorModal open={indicatorModalOpen} onClose={() => setIndicatorModalOpen(false)} />
            </SettingsGroup>
          </div>

          {/* AI & MCP Open Integration Hub (Meridian Streamlined IA) */}
          <div className="space-y-3">
            <SectionHeader
              title="AI 助手与 MCP 开放集成"
              description="一键导出持仓 Markdown 给任意大模型，或配置只读 Token 接入 Claude / Cursor / MCP 客户端"
            />
            <div className="card-surface p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <span
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px]"
                  style={ICON_TONE_STYLE.accent}
                >
                  <Bot className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="text-[14.5px] font-semibold tracking-tight">Folio AI OpenAPI &amp; MCP Server</div>
                  <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    管理只读访问密钥、查阅 <span className="mono">/llms.txt</span> 与 <span className="mono">/mcp</span> 端点并在浏览器在线试调工具。
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <CopyAiMarkdownButton label="一键复制 Markdown" />
                <Button variant="primary" size="sm" onClick={() => navigate('/ai')}>
                  <Bot className="h-3.5 w-3.5" /> 打开 AI 集成中心
                </Button>
              </div>
            </div>
          </div>

          {/* Studio Hero + Appearance Group */}
          <div className="space-y-3">
            <SectionHeader
              title="工作台布局、尺寸与组件工作室"
              description="全局调整信息密度、画布宽度、字号比例，或进入任意页面自由增删修改组件"
            />
            <div className="hero-surface p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <span
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl"
                    style={ICON_TONE_STYLE.accent}
                  >
                    <LayoutGrid className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold tracking-tight">模块化 12 列自由画布</div>
                    <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      支持拖拽排布、边缘拉动调宽调高、自定义监控板与目标进度器，一键切换交易员或长线投资者预设。
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setEditMode(true);
                      navigate('/cockpit');
                    }}
                  >
                    <LayoutGrid className="h-3.5 w-3.5" /> 进入驾驶舱布局编辑
                  </Button>
                  <Button variant="secondary" size="sm" onClick={openFeatureManager}>
                    <SlidersHorizontal className="h-3.5 w-3.5" /> 管理导航、预设与备份
                  </Button>
                </div>
              </div>

              <div
                className="rounded-2xl overflow-hidden divide-y md:divide-y-0 md:divide-x grid grid-cols-1 md:grid-cols-3"
                style={{
                  backgroundColor: 'var(--surface)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                  borderColor: 'var(--border)',
                }}
              >
                <div className="p-4 flex flex-col justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style={ICON_TONE_STYLE.accent}>
                      <Layers className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[13.5px] font-semibold">界面信息密度</div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>全局卡片边距与表格紧凑度</div>
                    </div>
                  </div>
                  <SegmentedControl<DensityMode>
                    size="xs"
                    block
                    value={layout.appearance.density}
                    onChange={(d) => updateAppearance({ density: d })}
                    options={[
                      { value: 'compact', label: '紧凑' },
                      { value: 'comfortable', label: '均衡' },
                      { value: 'spacious', label: '宽松' },
                    ]}
                  />
                </div>

                <div className="p-4 flex flex-col justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style={ICON_TONE_STYLE.info}>
                      <Maximize2 className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[13.5px] font-semibold">主画布宽度</div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>适配笔记本或超宽屏</div>
                    </div>
                  </div>
                  <SegmentedControl<CanvasWidthMode>
                    size="xs"
                    block
                    value={layout.appearance.canvasWidth}
                    onChange={(cw) => updateAppearance({ canvasWidth: cw })}
                    options={[
                      { value: 'standard', label: '标准' },
                      { value: 'wide', label: '宽屏' },
                      { value: 'full', label: '全宽' },
                    ]}
                  />
                </div>

                <div className="p-4 flex flex-col justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style={ICON_TONE_STYLE.success}>
                      <Type className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[13.5px] font-semibold">全局字号比例</div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>等比缩放文字与数字</div>
                    </div>
                  </div>
                  <SegmentedControl<FontScaleMode>
                    size="xs"
                    block
                    value={layout.appearance.fontScale}
                    onChange={(fs) => updateAppearance({ fontScale: fs })}
                    options={[
                      { value: 'sm', label: '小' },
                      { value: 'md', label: '标准' },
                      { value: 'lg', label: '大' },
                    ]}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== Tab 2: Brokers, Risk Guardrails & 13 Hot-Reload Settings ==================== */}
      {tab === 'brokers' && (
        <div className="space-y-4">
          {isDemo && (
            <div
              className="rounded-2xl px-4 py-3 text-[12.5px] flex items-start sm:items-center gap-3"
              style={{
                background: 'linear-gradient(90deg, var(--accent-soft), transparent)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
                color: 'var(--text-secondary)',
              }}
            >
              <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" style={{ color: 'var(--accent)' }} />
              <span>当前处于访客演示沙盒：仅展示默认配置基线，真实券商凭证、交易通道与写操作均已完全隔离。</span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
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
                    <select
                      disabled={isDemo}
                      value={form.quotes_provider}
                      onChange={(e) => setForm({ ...form, quotes_provider: e.target.value })}
                      className="field disabled:opacity-50"
                    >
                      {settingsData.options.quotes_provider.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </FieldBlock>

                  <FieldBlock label="税务成本默认算法 (HIFO)" icon={<Calculator className="h-3.5 w-3.5" />}>
                    <select
                      disabled={isDemo}
                      value={form.cost_basis_method}
                      onChange={(e) => setForm({ ...form, cost_basis_method: e.target.value as CostBasisMethod })}
                      className="field disabled:opacity-50"
                    >
                      {(settingsData.options.cost_basis_method ?? ['hifo', 'fifo', 'avg']).map((m) => (
                        <option key={m} value={m}>
                          {m === 'avg' ? '均价' : m.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </FieldBlock>

                  <FieldBlock label="展示时区" icon={<Globe className="h-3.5 w-3.5" />}>
                    <select
                      disabled={isDemo}
                      value={form.display_timezone}
                      onChange={(e) => setForm({ ...form, display_timezone: e.target.value })}
                      className="field disabled:opacity-50"
                    >
                      {settingsData.options.display_timezone.map((tz) => (
                        <option key={tz} value={tz}>
                          {tz}
                        </option>
                      ))}
                    </select>
                  </FieldBlock>

                  <FieldBlock label="自选同步策略" icon={<RefreshCw className="h-3.5 w-3.5" />}>
                    <select
                      disabled={isDemo}
                      value={form.manage_mode}
                      onChange={(e) => setForm({ ...form, manage_mode: e.target.value })}
                      className="field disabled:opacity-50"
                    >
                      <option value="mirror">mirror（镜像同步）</option>
                      <option value="additive">additive（只增不删）</option>
                    </select>
                  </FieldBlock>

                  <FieldBlock label="清理范围" icon={<SlidersHorizontal className="h-3.5 w-3.5" />}>
                    <select
                      disabled={isDemo}
                      value={form.prune_scope}
                      onChange={(e) => setForm({ ...form, prune_scope: e.target.value })}
                      className="field disabled:opacity-50"
                    >
                      <option value="ours">ours（仅清理本系统添加项）</option>
                      <option value="all">all（严格清理全部）</option>
                    </select>
                  </FieldBlock>
                </div>

                {/* Sub-section B: Scheduler Cadence */}
                <div className="p-4 sm:p-5 space-y-3" style={{ borderTop: '1px solid var(--border)' }}>
                  <div className="eyebrow">后台轮询与防抖节拍 (秒)</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {(
                      [
                        ['poll_seconds_market', '盘中持仓轮询 (s)'],
                        ['poll_seconds_offhours', '休市持仓轮询 (s)'],
                        ['orders_poll_seconds', '成交轮询间隔 (s)'],
                        ['quote_seconds', '行情轮询间隔 (s)'],
                        ['reconcile_seconds', '自选校准间隔 (s)'],
                        ['debounce_seconds', '持仓防抖 (s)'],
                      ] as const
                    ).map(([key, label]) => {
                      const lim = settingsData.limits[key];
                      return (
                        <FieldBlock
                          key={key}
                          label={label}
                          hint={lim ? `${lim.min}–${lim.max}` : undefined}
                          icon={<Clock className="h-3.5 w-3.5" />}
                        >
                          <input
                            type="number"
                            disabled={isDemo}
                            min={lim?.min}
                            max={lim?.max}
                            value={form[key]}
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === '') return;
                              const parsed = Number(raw);
                              if (Number.isFinite(parsed)) {
                                setForm({ ...form, [key]: parsed });
                              }
                            }}
                            className="field num disabled:opacity-50"
                          />
                        </FieldBlock>
                      );
                    })}
                  </div>
                </div>

                {/* Sub-section C: Dry Run Switch */}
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
      )}

      {/* ==================== Tab 3: System Runtime, Data Operations & Account ==================== */}
      {tab === 'system' && (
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
      )}
      </div>

      {/* Floating Unsaved Dirty Bar (clears mobile dock cleanly) */}
      {isDirty && !isDemo && (
        <div className="anim-pop fixed bottom-[calc(var(--dock-h)+env(safe-area-inset-bottom)+18px)] md:bottom-6 left-1/2 -translate-x-1/2 z-40 glass-dock flex items-center gap-3 rounded-full pl-4 pr-2.5 py-2 text-[13px] max-w-[calc(100vw-1.5rem)]">
          <span className="inline-flex items-center gap-2 font-medium whitespace-nowrap">
            <span className="h-2 w-2 rounded-full pulse-dot" style={{ backgroundColor: 'var(--accent)' }} />
            有未保存的热配置修改
          </span>
          <Button variant="ghost" size="sm" onClick={() => settingsData?.values && setForm(settingsData.values)}>
            放弃
          </Button>
          <Button variant="primary" size="sm" loading={saving} onClick={handleSaveSettings}>
            <Save className="h-3.5 w-3.5" /> 保存生效
          </Button>
        </div>
      )}
    </div>
  );
};

/* ---------- iOS-style Grouped Section Container ---------- */
const SettingsGroup: React.FC<{
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, description, action, children }) => (
  <section className="space-y-2.5">
    <SectionHeader title={title} description={description} action={action} className="px-1" />
    <div className="card-surface overflow-hidden divide-y" style={{ borderColor: 'var(--border)' }}>
      {children}
    </div>
  </section>
);

/* ---------- iOS-style Setting Row ---------- */
const SettingRow: React.FC<{
  icon?: React.ReactNode;
  tone?: IconTone;
  label: string;
  desc?: string;
  inlineControl?: boolean;
  stackControl?: boolean;
  children: React.ReactNode;
}> = ({ icon, tone = 'accent', label, desc, inlineControl = false, stackControl = false, children }) => (
  <div
    className={`px-4 sm:px-5 py-3 flex gap-3 ${
      inlineControl
        ? 'flex-row items-center justify-between'
        : stackControl
        ? 'flex-col items-stretch'
        : 'flex-col sm:flex-row sm:items-center sm:justify-between'
    }`}
    style={{ borderColor: 'var(--border)' }}
  >
    <div className="flex items-start sm:items-center gap-2.5 min-w-0">
      {icon && (
        <span
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg mt-0.5 sm:mt-0"
          style={ICON_TONE_STYLE[tone]}
        >
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <div className="font-medium text-[13.5px] leading-snug">{label}</div>
        {desc && (
          <div className="text-[11.5px] mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {desc}
          </div>
        )}
      </div>
    </div>
    <div className={`${inlineControl ? 'shrink-0' : stackControl ? 'pl-0 sm:pl-9' : 'pl-9 sm:pl-0 shrink-0'} max-w-full`}>
      {children}
    </div>
  </div>
);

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
