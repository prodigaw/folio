import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Cpu, Link2, Save, SlidersHorizontal } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { useInvalidatePortfolio, useSettingsQuery } from '../hooks/useAppQueries';
import type { HotSettings, SessionInfo, StateResponse } from '../types/api';
import { Badge, Button, PageHeaderCard, Skeleton } from '../components/ui/Primitives';
import { SettingsPrefsTab } from '../components/settings/SettingsPrefsTab';

const SettingsBrokersTab = lazy(() =>
  import('../components/settings/SettingsBrokersTab').then((m) => ({ default: m.SettingsBrokersTab }))
);
const SettingsSystemTab = lazy(() =>
  import('../components/settings/SettingsSystemTab').then((m) => ({ default: m.SettingsSystemTab }))
);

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
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const invalidate = useInvalidatePortfolio();
  const { ledgerMethod, setLedgerMethod, toast, confirm } = usePreferences();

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
  const [form, setForm] = useState<HotSettings | null>(null);
  const lastSyncedSettingsRef = useRef<string>('');
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState('');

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
      lastSyncedSettingsRef.current = JSON.stringify(res.values);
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
        {tab === 'prefs' && <SettingsPrefsTab />}
        <Suspense
          fallback={
            <div className="space-y-3" aria-busy="true">
              <Skeleton className="h-36 rounded-[var(--radius-card)]" />
              <Skeleton className="h-44 rounded-[var(--radius-card)]" />
            </div>
          }
        >
          {tab === 'brokers' && (
            <SettingsBrokersTab
              state={state}
              isDemo={isDemo}
              form={form}
              setForm={setForm}
              settingsData={settingsData}
              settingsLoading={settingsLoading}
              settingsError={settingsError}
              settingsErrObj={settingsErrObj}
              refetchSettings={refetchSettings}
              saving={saving}
              handleResetSettings={handleResetSettings}
              busyAction={busyAction}
              runDataOp={runDataOp}
            />
          )}
          {tab === 'system' && (
            <SettingsSystemTab
              session={session}
              state={state}
              isDemo={isDemo}
              sseConnected={sseConnected}
              busyAction={busyAction}
              runDataOp={runDataOp}
              onSync={onSync}
              onExportCsv={onExportCsv}
              onOpenImportCsv={onOpenImportCsv}
              onLogout={onLogout}
            />
          )}
        </Suspense>
      </div>

      {/* Floating Unsaved Dirty Bar (clears mobile dock cleanly) */}
      {isDirty && !isDemo && (
        <div className="anim-pop fixed bottom-[calc(var(--dock-h)+env(safe-area-inset-bottom)+18px+var(--update-banner-offset))] md:bottom-[calc(1.5rem+var(--update-banner-offset))] left-1/2 -translate-x-1/2 z-40 glass-dock flex items-center gap-3 rounded-full pl-4 pr-2.5 py-2 text-[13px] max-w-[calc(100vw-1.5rem)]">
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
