import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import { usePreferencesActions } from '../../context/PreferencesContext';
import type { MFASetupResponse, SessionInfo } from '../../types/api';
import { fmtRelativeTime } from '../../utils/format';
import { Badge, Button, Card, IconButton, QueryErrorPanel, Skeleton } from '../ui/Primitives';

export const MfaSecurityCard: React.FC<{
  session?: SessionInfo;
  isDemo: boolean;
}> = ({ session, isDemo }) => {
  const qc = useQueryClient();
  const { toast } = usePreferencesActions();

  const canManage = !isDemo && Boolean(session?.auth_enabled);
  const { data: status, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['auth-mfa-status'],
    queryFn: () => api.mfaStatus(),
    enabled: canManage,
    staleTime: 30_000,
    retry: false,
  });

  const [setupData, setSetupData] = useState<MFASetupResponse | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrError, setQrError] = useState(false);
  const [enablePass, setEnablePass] = useState('');
  const [enableCode, setEnableCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [actionMode, setActionMode] = useState<'none' | 'regen' | 'disable'>('none');
  const [actionPass, setActionPass] = useState('');
  const [actionCode, setActionCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!setupData?.otpauth_uri) {
      setQrDataUrl('');
      setQrError(false);
      return;
    }
    setQrDataUrl('');
    setQrError(false);
    void import('qrcode')
      .then((mod) =>
        mod.default.toDataURL(setupData.otpauth_uri, {
          margin: 1,
          width: 184,
          color: { dark: '#0f172a', light: '#ffffff' },
        })
      )
      .then((dataUrl) => {
        if (!cancelled) {
          setQrDataUrl(dataUrl);
          setQrError(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrDataUrl('');
          setQrError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [setupData?.otpauth_uri]);

  const handleBeginSetup = async () => {
    setBusy(true);
    try {
      const res = await api.mfaSetup();
      setSetupData(res);
      setRecoveryCodes(null);
      setEnablePass('');
      setEnableCode('');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '初始化 MFA 密钥失败', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.mfaEnable(enablePass, enableCode);
      setSetupData(null);
      setEnablePass('');
      setEnableCode('');
      setRecoveryCodes(res.recovery_codes);
      await qc.invalidateQueries({ queryKey: ['auth-mfa-status'] });
      await qc.invalidateQueries({ queryKey: ['session'] });
      toast('已成功启用 TOTP 双因素认证，请立即妥善保存一次性恢复码', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '启用双因素认证失败', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (actionMode === 'regen') {
        const res = await api.mfaRegenerateRecovery(actionPass, actionCode);
        setRecoveryCodes(res.recovery_codes);
        setActionMode('none');
        setActionPass('');
        setActionCode('');
        await qc.invalidateQueries({ queryKey: ['auth-mfa-status'] });
        toast('已重新生成 8 枚一次性恢复码，旧恢复码已立即失效', 'success');
      } else if (actionMode === 'disable') {
        await api.mfaDisable(actionPass, actionCode);
        setActionMode('none');
        setActionPass('');
        setActionCode('');
        setRecoveryCodes(null);
        await qc.invalidateQueries({ queryKey: ['auth-mfa-status'] });
        await qc.invalidateQueries({ queryKey: ['session'] });
        toast('已关闭管理员双因素认证 (MFA)', 'warning');
      }
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '操作失败，请检查密码与验证码', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string, msg: string, isSecret = false) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(msg, 'success');
      if (isSecret) {
        setCopiedSecret(true);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopiedSecret(false);
        }, 1800);
      }
    } catch {
      toast('剪贴板写入受限，请手动选中复制', 'warning');
    }
  };

  const downloadRecoveryCodes = (codes: string[]) => {
    const content = [
      'Folio Workstation v4 — MFA 一次性恢复码 (请离线安全保存)',
      `生成时间: ${new Date().toISOString()}`,
      `管理员账号: ${session?.user || 'owner'}`,
      '',
      ...codes.map((c, idx) => `${String(idx + 1).padStart(2, '0')}. ${c}`),
      '',
      '提示：每枚恢复码仅可使用一次，丢失手机验证器时可用于登录或关闭 MFA。',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'folio-mfa-recovery-codes.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    toast('已导出恢复码文本文件，请移至离线加密介质保存', 'success');
  };

  const enabled = Boolean(status?.enabled);

  return (
    <Card
      title="双因素认证与登录安全 (TOTP MFA)"
      subtitle="使用 RFC 6238 动态口令验证器（Google Authenticator / Apple 密码 / 1Password / Bitwarden）与一次性恢复码加固管理员账号"
      icon={<ShieldCheck className="h-4 w-4" />}
      action={
        !canManage ? (
          <Badge tone="neutral">{isDemo ? '演示只读' : '本地免密模式'}</Badge>
        ) : isLoading ? (
          <Badge tone="neutral">读取中…</Badge>
        ) : isError ? (
          <Badge tone="danger" dot>
            状态读取失败
          </Badge>
        ) : enabled ? (
          <Badge tone="success" dot>
            已受 MFA 保护
          </Badge>
        ) : (
          <Badge tone="warning" dot>
            未开启 MFA
          </Badge>
        )
      }
    >
      {!canManage ? (
        <div
          className="rounded-2xl px-4 py-3 text-[12.5px] leading-relaxed"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            color: 'var(--text-secondary)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          {isDemo
            ? '访客演示模式为只读沙盒。登录管理员主账号后，可在此绑定 TOTP 身份验证器并生成 8 枚一次性恢复码。'
            : '当前运行在本地免密模式，未启用 Web 登录认证；在 config.yaml 开启账号密码认证后即可启用 TOTP MFA。'}
        </div>
      ) : isLoading ? (
        <div className="space-y-2 py-1" aria-busy="true" aria-label="正在读取双因素认证状态">
          <Skeleton className="h-14" />
        </div>
      ) : isError ? (
        <QueryErrorPanel
          title="无法读取双因素认证 (MFA) 状态"
          error={error}
          onRetry={() => void refetch()}
          compact
        />
      ) : (
        <div className="space-y-4">
          {/* One-time Recovery Codes Reveal Panel */}
          {recoveryCodes && recoveryCodes.length > 0 && (
            <div
              role="region"
              aria-label="一次性恢复码"
              className="rounded-2xl p-4 space-y-3"
              style={{
                backgroundColor: 'var(--status-warning-soft)',
                boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-warning) 35%, transparent)',
              }}
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" style={{ color: 'var(--status-warning)' }} />
                <div className="space-y-1 text-xs">
                  <div className="font-semibold" style={{ color: 'var(--text)' }}>
                    请立即备份这 {recoveryCodes.length} 枚一次性恢复码（关闭后不可再次查看）
                  </div>
                  <p style={{ color: 'var(--text-secondary)' }}>
                    服务器仅存储恢复码的 SHA-256 哈希；若更换手机或丢失验证器，可用任意一枚恢复码完成登录。
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {recoveryCodes.map((code) => (
                  <div
                    key={code}
                    className="mono rounded-xl px-3 py-2 text-center text-[13px] font-bold tracking-wider select-all"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--text)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    {code}
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void copyText(recoveryCodes.join('\n'), '已复制全部 8 枚恢复码')}
                >
                  <Copy className="h-3.5 w-3.5" /> 复制全部恢复码
                </Button>
                <Button size="sm" variant="secondary" onClick={() => downloadRecoveryCodes(recoveryCodes)}>
                  <Download className="h-3.5 w-3.5" /> 下载 .txt 备份
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRecoveryCodes(null)}>
                  我已安全保存，关闭展示
                </Button>
              </div>
            </div>
          )}

          {/* State 1: MFA Disabled & not setting up yet */}
          {!enabled && !setupData && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl p-4" style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}>
              <div className="space-y-1 text-xs">
                <div className="text-[13.5px] font-semibold" style={{ color: 'var(--text)' }}>
                  推荐开启 TOTP 双因素认证
                </div>
                <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  开启后每次登录需输入 6 位动态口令，密钥以 AES-256-GCM 加密存储于服务端，支持单次防重放校验与 8 枚离线恢复码。
                </p>
              </div>
              <Button variant="primary" size="md" loading={busy} onClick={() => void handleBeginSetup()}>
                <Smartphone className="h-4 w-4" /> 开启双因素认证
              </Button>
            </div>
          )}

          {/* State 2: Active Enrollment Wizard */}
          {!enabled && setupData && (
            <form
              method="post"
              onSubmit={(e) => void handleConfirmEnable(e)}
              className="rounded-2xl p-4 sm:p-5 space-y-4"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
                <div className="md:col-span-4 flex flex-col items-center gap-2.5">
                  <div
                    className="rounded-2xl p-3"
                    style={{
                      backgroundColor: 'var(--logo-plate)',
                      boxShadow: 'inset 0 0 0 1px var(--border), var(--shadow-control)',
                    }}
                  >
                    {qrDataUrl ? (
                      <img src={qrDataUrl} alt="TOTP 绑定二维码" width={184} height={184} className="block" />
                    ) : qrError ? (
                      <div
                        role="status"
                        className="h-[184px] w-[184px] flex flex-col items-center justify-center gap-2 px-3 text-center text-xs"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <AlertTriangle className="h-5 w-5 shrink-0" style={{ color: 'var(--status-warning)' }} />
                        <div className="font-semibold" style={{ color: 'var(--text)' }}>
                          二维码生成失败
                        </div>
                        <p className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                          请手动输入或复制右侧 32 位 Base32 密钥完成绑定
                        </p>
                      </div>
                    ) : (
                      <div className="h-[184px] w-[184px] flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
                        生成二维码中…
                      </div>
                    )}
                  </div>
                  <span className="text-[11px] text-center" style={{ color: 'var(--text-muted)' }}>
                    {qrError ? '可直接复制右侧 Base32 密钥手动录入验证器' : '使用手机身份验证器扫描二维码'}
                  </span>
                </div>
                <div className="md:col-span-8 space-y-3.5 text-xs">
                  <div className="space-y-1">
                    <div className="font-semibold text-[13.5px]" style={{ color: 'var(--text)' }}>
                      第 1 步：在验证器中添加 Folio 账号
                    </div>
                    <p style={{ color: 'var(--text-secondary)' }}>
                      若无法扫码，可手动输入下方 32 位 Base32 密钥（30 秒周期 · SHA1 · 6 位数字）：
                    </p>
                    <div className="flex items-center gap-2 pt-1">
                      <code
                        className="mono flex-1 rounded-xl px-3 py-2 text-[12.5px] font-semibold tracking-wider break-all select-all"
                        style={{ backgroundColor: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        {setupData.secret}
                      </code>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => void copyText(setupData.secret, '已复制 TOTP 密钥', true)}
                      >
                        {copiedSecret ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedSecret ? '已复制' : '复制'}
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-2 pt-1">
                    <div className="font-semibold text-[13.5px]" style={{ color: 'var(--text)' }}>
                      第 2 步：核验当前密码与首组 6 位验证码
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block space-y-1">
                        <span style={{ color: 'var(--text-muted)' }}>当前管理员密码</span>
                        <input
                          type="password"
                          required
                          autoComplete="current-password"
                          value={enablePass}
                          onChange={(e) => setEnablePass(e.target.value)}
                          placeholder="输入当前登录密码"
                          className="field"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span style={{ color: 'var(--text-muted)' }}>6 位动态验证码</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          required
                          maxLength={12}
                          value={enableCode}
                          onChange={(e) => setEnableCode(e.target.value)}
                          placeholder="例如 123456"
                          className="field mono tracking-widest font-semibold"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button type="submit" variant="primary" size="md" loading={busy}>
                      <ShieldCheck className="h-4 w-4" /> 验证并启用 MFA
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="md"
                      onClick={() => {
                        setSetupData(null);
                        setEnablePass('');
                        setEnableCode('');
                      }}
                    >
                      取消
                    </Button>
                  </div>
                </div>
              </div>
            </form>
          )}

          {/* State 3: MFA Enabled Summary + Manage Actions */}
          {enabled && (
            <div className="space-y-3">
              <div
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl p-4"
                style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <div className="space-y-1 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13.5px] font-semibold" style={{ color: 'var(--text)' }}>
                      TOTP 动态口令验证已激活
                    </span>
                    <Badge tone={status && status.recovery_codes_remaining <= 2 ? 'warning' : 'neutral'}>
                      剩余恢复码 {status?.recovery_codes_remaining ?? 0} / 8 枚
                    </Badge>
                  </div>
                  <p style={{ color: 'var(--text-muted)' }}>
                    {status?.updated_at ? `最近更新：${fmtRelativeTime(status.updated_at)} · ` : ''}
                    登录时支持输入 6 位验证器动态码或一次性恢复码。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setActionMode(actionMode === 'regen' ? 'none' : 'regen');
                      setActionPass('');
                      setActionCode('');
                    }}
                  >
                    <KeyRound className="h-3.5 w-3.5" /> 重置恢复码
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setActionMode(actionMode === 'disable' ? 'none' : 'disable');
                      setActionPass('');
                      setActionCode('');
                    }}
                  >
                    <ShieldAlert className="h-3.5 w-3.5" /> 关闭 MFA
                  </Button>
                  <IconButton size="sm" label="刷新 MFA 状态" onClick={() => void refetch()}>
                    <RefreshCw className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              </div>

              {actionMode !== 'none' && (
                <form
                  method="post"
                  onSubmit={(e) => void handleActionSubmit(e)}
                  className="rounded-2xl p-4 space-y-3 text-xs"
                  style={{
                    backgroundColor: actionMode === 'disable' ? 'var(--status-danger-soft)' : 'var(--surface-subtle)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  <div className="font-semibold text-[13px] flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5" />
                    {actionMode === 'regen'
                      ? '重新生成 8 枚一次性恢复码（旧恢复码将立即作废）'
                      : '确认关闭管理员双因素认证 (MFA)'}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span style={{ color: 'var(--text-muted)' }}>当前管理员密码</span>
                      <input
                        type="password"
                        required
                        autoComplete="current-password"
                        value={actionPass}
                        onChange={(e) => setActionPass(e.target.value)}
                        placeholder="输入管理员密码"
                        className="field"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span style={{ color: 'var(--text-muted)' }}>
                        {actionMode === 'regen' ? '当前 6 位动态验证码' : '6 位动态验证码或恢复码'}
                      </span>
                      <input
                        type="text"
                        required
                        autoComplete="one-time-code"
                        value={actionCode}
                        onChange={(e) => setActionCode(e.target.value)}
                        placeholder={actionMode === 'regen' ? '输入 6 位动态码' : '输入 6 位动态码或 XXXX-XXXX-XXXX'}
                        className="field mono font-semibold tracking-wider"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="submit"
                      size="sm"
                      variant={actionMode === 'disable' ? 'danger' : 'primary'}
                      loading={busy}
                    >
                      {actionMode === 'regen' ? '确认重置恢复码' : '确认关闭 MFA'}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setActionMode('none')}>
                      取消
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
};
