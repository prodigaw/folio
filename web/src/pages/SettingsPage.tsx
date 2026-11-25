import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Cpu,
  Download,
  LayoutGrid,
  Link2,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Upload,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, downloadEndpointFile } from '../api/client';
import {
  usePreferences,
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
import { fmtMoney, fmtRelativeTime } from '../utils/format';
import { Badge, Button, Card, PageHeaderCard, SegmentedControl, Switch } from '../components/ui/Primitives';

type SettingsTab = 'prefs' | 'brokers' | 'system';
const SETTINGS_TABS: SettingsTab[] = ['prefs', 'brokers', 'system'];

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
    theme, setTheme,
    updown, setUpdown,
    privacy, setPrivacy,
    refreshSec, setRefreshSec,
    klineRange, setKlineRange,
    subInd, setSubInd,
    showBoll, setShowBoll,
    benchmark, setBenchmark,
    ledgerMethod, setLedgerMethod,
    toast, confirm,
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
  const { data: settingsData } = useSettingsQuery(true);
  const { data: metricsData } = useMetricsQuery(tab === 'system' && !isDemo);
  const [form, setForm] = useState<HotSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState('');

  useEffect(() => {
    if (settingsData?.values) {
      setForm(settingsData.values);
    }
  }, [settingsData]);

  const isDirty = Boolean(
    form && settingsData?.values && JSON.stringify(form) !== JSON.stringify(settingsData.values)
  );

  const handleSaveSettings = async () => {
    if (!form || isDemo) return;
    setSaving(true);
    try {
      await api.updateSettings(form);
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

  return (
    <div className="max-w-5xl mx-auto space-y-4 pb-16">
      <PageHeaderCard<SettingsTab>
        title="系统与工作台设置"
        subtitle="管理外观配色、分析默认参数、多券商热配置与本地数据维护"
        badge={
          <Badge tone={state?.status?.health === 'healthy' ? 'success' : state?.status?.health === 'error' ? 'danger' : 'warning'}>
            {state?.status?.health_reason || '运行中'}
          </Badge>
        }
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

      {/* Tab 1: Local Workstation Preferences */}
      {tab === 'prefs' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card title="外观与市场配色" subtitle="行情涨跌色与系统成功/危险提示完全解耦">
            <div className="space-y-4 text-sm">
              <SettingRow label="界面主题" desc="浅色暖纸 / 深色曜石 / 跟随系统">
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
              <SettingRow label="涨跌色彩方案" desc="仅切换行情涨跌色，不影响撤单/风控告警颜色">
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
              <SettingRow label="隐私金额遮罩" desc="隐藏净资产、现金、已实现盈亏与成本价参考线">
                <Switch checked={privacy} onChange={setPrivacy} label="隐私金额遮罩" />
              </SettingRow>
            </div>
          </Card>

          <Card title="分析与图表默认参数">
            <div className="space-y-4 text-sm">
              <SettingRow label="默认净值对比基准" desc="驾驶舱净值曲线默认对比指数">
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
              <SettingRow label="前端账本税批视图默认算法">
                <SegmentedControl<CostBasisMethod>
                  size="xs"
                  value={ledgerMethod}
                  onChange={setLedgerMethod}
                  options={[
                    { value: 'hifo', label: 'HIFO' },
                    { value: 'fifo', label: 'FIFO' },
                    { value: 'avg', label: 'AVG' },
                  ]}
                />
              </SettingRow>
              <SettingRow label="轮询兜底间隔">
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
              <SettingRow label="K 线默认周期 / 副图 / BOLL">
                <div className="flex flex-wrap items-center gap-2">
                  <SegmentedControl<KlineRange>
                    size="xs"
                    value={klineRange}
                    onChange={setKlineRange}
                    options={[
                      { value: 'day', label: '日K' },
                      { value: 'week', label: '周K' },
                      { value: '60m', label: '60分' },
                      { value: '5m', label: '5分' },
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
                    ]}
                  />
                  <Switch checked={showBoll} onChange={setShowBoll} label="BOLL" />
                </div>
              </SettingRow>
            </div>
          </Card>

          <Card
            title="工作台布局、尺寸与组件工作室"
            subtitle="全局调整信息密度、画布宽度、字号比例，或进入任意页面自由增删修改组件"
            className="lg:col-span-2"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="xs"
                  onClick={() => {
                    setEditMode(true);
                    navigate('/cockpit');
                  }}
                >
                  <LayoutGrid className="h-3.5 w-3.5" /> 进入驾驶舱布局编辑
                </Button>
                <Button variant="secondary" size="xs" onClick={openFeatureManager}>
                  <SlidersHorizontal className="h-3.5 w-3.5" /> 管理导航、预设与备份
                </Button>
              </div>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
              <SettingRow label="界面信息密度" desc="全局卡片边距与表格紧凑度">
                <SegmentedControl<DensityMode>
                  size="xs"
                  value={layout.appearance.density}
                  onChange={(d) => updateAppearance({ density: d })}
                  options={[
                    { value: 'compact', label: '紧凑' },
                    { value: 'comfortable', label: '均衡' },
                    { value: 'spacious', label: '宽松' },
                  ]}
                />
              </SettingRow>
              <SettingRow label="主画布宽度" desc="适配笔记本或超宽屏">
                <SegmentedControl<CanvasWidthMode>
                  size="xs"
                  value={layout.appearance.canvasWidth}
                  onChange={(cw) => updateAppearance({ canvasWidth: cw })}
                  options={[
                    { value: 'standard', label: '标准' },
                    { value: 'wide', label: '宽屏' },
                    { value: 'full', label: '全宽' },
                  ]}
                />
              </SettingRow>
              <SettingRow label="全局字号比例" desc="等比缩放文字与数字">
                <SegmentedControl<FontScaleMode>
                  size="xs"
                  value={layout.appearance.fontScale}
                  onChange={(fs) => updateAppearance({ fontScale: fs })}
                  options={[
                    { value: 'sm', label: '小' },
                    { value: 'md', label: '标准' },
                    { value: 'lg', label: '大' },
                  ]}
                />
              </SettingRow>
            </div>
          </Card>
        </div>
      )}

      {/* Tab 2: Brokers, Risk Guardrails & 13 Hot-Reload Settings */}
      {tab === 'brokers' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card title="已接入美股券商能力矩阵" subtitle="不同券商按官方 API 规范独立约束下单粒度">
              <div className="space-y-2.5 text-xs">
                <div className="rounded-xl p-3 flex items-center justify-between" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div>
                    <div className="font-bold">Charles Schwab (嘉信理财)</div>
                    <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>仅整股委托 · 支持 120d 流水/HIFO · WSS 实时流 · {state?.status?.schwab?.mode || 'csv'}</div>
                  </div>
                  <Badge tone={state?.status?.schwab?.enabled ? 'success' : 'neutral'}>
                    {state?.status?.schwab?.enabled ? '已启用' : '演示/未配'}
                  </Badge>
                </div>
                <div className="rounded-xl p-3 flex items-center justify-between" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div>
                    <div className="font-bold">Interactive Brokers (盈透 Client Portal)</div>
                    <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>支持美股碎股（小数股数）与按美元金额（cashQty）下单</div>
                  </div>
                  <Badge tone={state?.status?.brokers?.ibkr?.enabled ? 'success' : 'neutral'}>
                    {state?.status?.brokers?.ibkr?.enabled ? '已启用' : '演示/未配'}
                  </Badge>
                </div>
              </div>
            </Card>

            <Card title="交易风控护栏（只读）" subtitle="核心风控阈值仅允许在服务端 config.yaml 或环境变量修改">
              <div className="grid grid-cols-2 gap-2.5 text-xs mb-3">
                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>交易模式 / 开关</div>
                  <div className="font-bold uppercase mt-0.5">{trading?.mode || 'disabled'} ({trading?.can_trade ? '开放' : '关闭'})</div>
                </div>
                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>单笔金额上限 / 预检令牌</div>
                  <div className="num font-bold mt-0.5">
                    {trading?.max_order_notional ? fmtMoney(trading.max_order_notional) : '不限'} · {trading?.require_preview ? '180s' : '关'}
                  </div>
                </div>
              </div>
              <p className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                <ShieldCheck className="h-4 w-4 shrink-0" style={{ color: 'var(--status-info)' }} />
                {trading?.reason}
              </p>
            </Card>
          </div>

          <Card
            title="13 项后端运行时热配置"
            subtitle="原子校验并写入 runtime_settings，即时生效且唤醒全部调度协程"
            action={
              !isDemo && (
                <Button variant="secondary" size="xs" disabled={saving} onClick={handleResetSettings}>
                  <RotateCcw className="h-3.5 w-3.5" /> 恢复默认
                </Button>
              )
            }
          >
            {form && settingsData ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                <div>
                  <label className="block font-medium mb-1">moomoo 自选分组</label>
                  <input
                    list="moomoo-groups-list"
                    disabled={isDemo}
                    value={form.group}
                    onChange={(e) => setForm({ ...form, group: e.target.value })}
                    className="h-9 w-full rounded-xl px-3 outline-none disabled:opacity-50"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
                  />
                  <datalist id="moomoo-groups-list">
                    {settingsData.options.moomoo_groups.map((g) => (
                      <option key={g} value={g} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block font-medium mb-1">行情提供源 (Moomoo → Schwab 兜底)</label>
                  <select
                    disabled={isDemo}
                    value={form.quotes_provider}
                    onChange={(e) => setForm({ ...form, quotes_provider: e.target.value })}
                    className="h-9 w-full rounded-xl px-3 outline-none disabled:opacity-50"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
                  >
                    {settingsData.options.quotes_provider.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium mb-1">税务成本默认算法 (HIFO)</label>
                  <select
                    disabled={isDemo}
                    value={form.cost_basis_method}
                    onChange={(e) => setForm({ ...form, cost_basis_method: e.target.value as CostBasisMethod })}
                    className="h-9 w-full rounded-xl px-3 outline-none disabled:opacity-50"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
                  >
                    {(settingsData.options.cost_basis_method ?? ['hifo', 'fifo', 'avg']).map((m) => (
                      <option key={m} value={m}>{m.toUpperCase()}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium mb-1">展示时区</label>
                  <select
                    disabled={isDemo}
                    value={form.display_timezone}
                    onChange={(e) => setForm({ ...form, display_timezone: e.target.value })}
                    className="h-9 w-full rounded-xl px-3 outline-none disabled:opacity-50"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
                  >
                    {settingsData.options.display_timezone.map((tz) => (
                      <option key={tz} value={tz}>{tz}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium mb-1">自选同步策略</label>
                  <select
                    disabled={isDemo}
                    value={form.manage_mode}
                    onChange={(e) => setForm({ ...form, manage_mode: e.target.value })}
                    className="h-9 w-full rounded-xl px-3 outline-none disabled:opacity-50"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
                  >
                    <option value="mirror">mirror（镜像同步）</option>
                    <option value="additive">additive（只增不删）</option>
                  </select>
                </div>

                <div>
                  <label className="block font-medium mb-1">清理范围</label>
                  <select
                    disabled={isDemo}
                    value={form.prune_scope}
                    onChange={(e) => setForm({ ...form, prune_scope: e.target.value })}
                    className="h-9 w-full rounded-xl px-3 outline-none disabled:opacity-50"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
                  >
                    <option value="ours">ours（仅清理本系统添加项）</option>
                    <option value="all">all（严格清理全部）</option>
                  </select>
                </div>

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
                    <div key={key}>
                      <label className="block font-medium mb-1">
                        {label} <span style={{ color: 'var(--text-muted)' }}>({lim?.min}–{lim?.max})</span>
                      </label>
                      <input
                        type="number"
                        disabled={isDemo}
                        min={lim?.min}
                        max={lim?.max}
                        value={form[key]}
                        onChange={(e) => setForm({ ...form, [key]: Number(e.target.value) })}
                        className="num h-9 w-full rounded-xl px-3 outline-none disabled:opacity-50"
                        style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
                      />
                    </div>
                  );
                })}

                <div className="flex items-center justify-between rounded-xl px-3 py-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <span>自选股同步演练 (Dry Run)</span>
                  <Switch disabled={isDemo} checked={form.sync_dry_run} onChange={(v) => setForm({ ...form, sync_dry_run: v })} />
                </div>
              </div>
            ) : (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>正在加载配置…</p>
            )}
          </Card>
        </div>
      )}

      {/* Tab 3: System Runtime, Data Operations & Account */}
      {tab === 'system' && (
        <div className="space-y-4">
          <Card title="数据同步与导入导出">
            <div className="flex flex-wrap gap-2">
              {!isDemo && (
                <>
                  <Button variant="primary" size="sm" loading={busyAction === 'full'} onClick={() => void runDataOp('full', () => onSync('full'))}>
                    <RefreshCw className="h-3.5 w-3.5" /> 全量同步
                  </Button>
                  <Button variant="secondary" size="sm" loading={busyAction === 'pos'} onClick={() => void runDataOp('pos', () => onSync('positions'))}>
                    同步持仓
                  </Button>
                  <Button variant="secondary" size="sm" loading={busyAction === 'quotes'} onClick={() => void runDataOp('quotes', () => onSync('quotes'))}>
                    刷新行情
                  </Button>
                  <Button variant="secondary" size="sm" loading={busyAction === 'tx'} onClick={() => void runDataOp('tx', () => onSync('transactions'))}>
                    同步流水
                  </Button>
                  <Button variant="secondary" size="sm" loading={busyAction === 'bench'} onClick={() => void runDataOp('bench', () => onSync('benchmarks'))}>
                    刷新基准指数
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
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
                  {state?.status?.mode === 'csv' && (
                    <Button variant="secondary" size="sm" onClick={onOpenImportCsv}>
                      <Upload className="h-3.5 w-3.5" /> 导入嘉信 CSV
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => void downloadEndpointFile('/api/v1/import/template', 'positions_template.csv')}>
                    <Download className="h-3.5 w-3.5" /> CSV 模板
                  </Button>
                </>
              )}
              <Button variant="secondary" size="sm" onClick={onExportCsv}>
                <Download className="h-3.5 w-3.5" /> 导出持仓 CSV
              </Button>
            </div>
          </Card>

          <Card title="工作台运行态、SSE 与后台调度">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs mb-4">
              <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>SSE 实时通道</div>
                <div className="font-bold mt-0.5">{sseConnected ? '已连接' : '轮询备用'} ({state?.status?.sse_clients ?? 0} 客户端)</div>
              </div>
              <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>行情源 / 覆盖</div>
                <div className="num font-bold mt-0.5">{state?.status?.quotes?.last_source || '—'} ({state?.status?.quotes?.priced}/{state?.status?.quotes?.total})</div>
              </div>
              <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>moomoo 自选分组</div>
                <div className="font-bold mt-0.5">{state?.status?.moomoo?.group} ({state?.status?.moomoo?.present} 项)</div>
              </div>
              <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>服务端版本</div>
                <div className="num font-bold mt-0.5">v{state?.server?.version || '4.0.0'}</div>
              </div>
            </div>

            {metricsData && (
              <div className="mb-4 rounded-xl p-3 space-y-2 text-xs" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">实时遥测与存储性能 (Telemetry)</span>
                  <a
                    href="/api/v1/metrics?format=prometheus"
                    target="_blank"
                    rel="noreferrer"
                    className="underline text-[11px]"
                    style={{ color: 'var(--accent)' }}
                  >
                    Prometheus /metrics ↗
                  </a>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 num">
                  <div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>HTTP 请求 / 平均耗时</div>
                    <div className="font-bold">{metricsData.http_requests_total} · {metricsData.http_avg_latency_ms}ms</div>
                  </div>
                  <div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>读模型缓存命中率</div>
                    <div className="font-bold" style={{ color: 'var(--status-success)' }}>{metricsData.portfolio_hit_rate_pct}%</div>
                  </div>
                  <div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>SQLite 写入 / 均耗</div>
                    <div className="font-bold">{metricsData.sqlite_writes_total} · {metricsData.sqlite_avg_write_ms}ms</div>
                  </div>
                  <div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Go 堆内存 / 协程</div>
                    <div className="font-bold">{metricsData.heap_alloc_mb} MB · {metricsData.goroutines} G</div>
                  </div>
                </div>
              </div>
            )}

            <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>最近 10 条系统审计事件</div>
            <ul className="divide-y text-xs" style={{ borderColor: 'var(--border)' }}>
              {(state?.events ?? []).slice(0, 10).map((ev) => (
                <li key={ev.id} className="flex items-start justify-between gap-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge tone={ev.level === 'error' ? 'danger' : ev.level === 'warn' ? 'warning' : 'neutral'}>{ev.category}</Badge>
                    <span className="truncate">{ev.message}</span>
                  </div>
                  <span className="num shrink-0 text-[11px]" style={{ color: 'var(--text-muted)' }}>{fmtRelativeTime(ev.ts)}</span>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="账户会话与客户端">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-semibold text-sm">
                  当前身份：{isDemo ? '访客演示（双券商只读预览）' : session?.auth_enabled ? `管理员 ${session.user}` : '本地免密模式'}
                </div>
                <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  登录会话采用服务端可吊销 Session，退出登录后凭证立即失效。
                </p>
              </div>
              <div className="flex items-center gap-2">
                {androidVersion && (
                  <Button variant="secondary" size="sm" onClick={() => window.FolioApp?.checkUpdate?.()}>
                    <Smartphone className="h-3.5 w-3.5" /> Android v{androidVersion} 检查更新
                  </Button>
                )}
                {isDemo ? (
                  <Button variant="primary" size="sm" onClick={() => navigate('/login')}>
                    <LogIn className="h-3.5 w-3.5" /> 登录管理员账号
                  </Button>
                ) : session?.auth_enabled ? (
                  <Button variant="danger" size="sm" onClick={onLogout}>
                    <LogOut className="h-3.5 w-3.5" /> 退出登录
                  </Button>
                ) : null}
              </div>
            </div>
          </Card>

          <Card
            title="Android 免维护客户端方案 (零独立代码维护 · 随服务端自动热更新)"
            subtitle="提供原生级 PWA (WebAPK) 与 21KB 纯在线 WebView 壳两种免维护形态，服务端发版后手机打开即同步最新界面"
            action={
              <Badge tone={isStandalone ? 'success' : 'info'}>
                {androidVersion ? `Android 壳 v${androidVersion}` : isStandalone ? '已运行在独立 App 模式' : '支持一键安装'}
              </Badge>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="rounded-xl p-3.5 space-y-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm flex items-center gap-1.5">
                    <Smartphone className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 方案一：PWA 原生级桌面应用 (推荐)
                  </span>
                  <Badge tone="success">0 APK 维护</Badge>
                </div>
                <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  利用 Android Chrome / Edge 的 <strong>WebAPK</strong> 机制编译为独立全屏系统应用（无浏览器地址栏、独立多任务卡片、支持长按桌面图标直达「驾驶舱 / 个股投研 / 持仓 / 账本 / 雷达」），网络优先策略确保永不卡旧缓存。
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button variant="primary" size="sm" onClick={() => void handleInstallPwa()}>
                    <Smartphone className="h-3.5 w-3.5" />
                    {canInstallPwa ? '一键安装 Folio 到手机桌面' : '查看 PWA 安装步骤'}
                  </Button>
                </div>
              </div>

              <div className="rounded-xl p-3.5 space-y-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm flex items-center gap-1.5">
                    <Download className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 方案二：21KB 纯在线 WebView 壳 APK
                  </span>
                  <Badge tone="neutral">21.3 KB</Badge>
                </div>
                <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  服务器已内置托管超轻量签名安装包 <code>folio-latest.apk</code>（仅 21 KB，内部不打包任何静态网页，启动直接加载线上最新工作台并支持 CSV 导入导出），安装一次后<strong>终身无需随前端改版重新编译 APK</strong>。
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <a
                    href="/static/download/folio-latest.apk"
                    download="folio-latest.apk"
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--text)',
                      border: '1px solid var(--border-strong)',
                    }}
                  >
                    <Download className="h-3.5 w-3.5" /> 直接下载 folio-latest.apk
                  </a>
                </div>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* Floating Unsaved Dirty Bar */}
      {isDirty && !isDemo && (
        <div className="fixed bottom-20 md:bottom-5 left-1/2 -translate-x-1/2 z-40 popover-surface flex items-center gap-3 rounded-2xl px-4 py-2.5 text-xs">
          <span className="font-medium">有未保存的热配置修改</span>
          <Button variant="secondary" size="xs" onClick={() => settingsData?.values && setForm(settingsData.values)}>
            放弃
          </Button>
          <Button variant="primary" size="xs" loading={saving} onClick={handleSaveSettings}>
            <Save className="h-3.5 w-3.5" /> 保存生效
          </Button>
        </div>
      )}
    </div>
  );
};

const SettingRow: React.FC<{ label: string; desc?: string; children: React.ReactNode }> = ({
  label,
  desc,
  children,
}) => (
  <div className="flex flex-wrap items-center justify-between gap-3">
    <div>
      <div className="font-medium text-sm">{label}</div>
      {desc && <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{desc}</div>}
    </div>
    {children}
  </div>
);
