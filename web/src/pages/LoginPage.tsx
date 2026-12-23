import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Lock,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, clearBootPrefetches } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { clearOwnerWorkspaceCache } from '../context/WorkspaceLayoutContext';
import { clearCachedState } from '../hooks/useAppQueries';
import { AlertBanner, Badge, Button, IconButton } from '../components/ui/Primitives';
import { BrandMark } from '../components/ui/BrandMark';
import { clearLogoMemoryCache } from '../components/ui/TickerBadge';
import { clearPersistedDrawings } from '../utils/sessionCleanup';

export const LoginPage: React.FC<{ publicDemo?: boolean }> = ({ publicDemo = true }) => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast, resolvedTheme, setTheme, setAccountScope } = usePreferences();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const completeLogin = (usedRecovery?: boolean, remaining?: number) => {
    setPassword('');
    setMfaChallenge('');
    setMfaCode('');
    clearBootPrefetches();
    clearCachedState();
    setAccountScope('ALL');
    try {
      window.localStorage.removeItem('folio.accountScope');
    } catch {
      // ignore storage errors
    }
    qc.clear();
    if (usedRecovery) {
      toast(`已通过一次性恢复码登录（剩余 ${remaining ?? 0} 枚恢复码）`, 'warning');
    } else {
      toast('登录成功，欢迎回到 Folio', 'success');
    }
    navigate('/cockpit', { replace: true });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api.login(username, password);
      if (res.mfa_required && res.mfa_challenge) {
        setPassword('');
        setMfaChallenge(res.mfa_challenge);
        setMfaCode('');
        setUseRecovery(false);
        return;
      }
      completeLogin(res.mfa_used_recovery, res.recovery_codes_remaining);
    } catch (err) {
      setPassword('');
      setError(err instanceof ApiError ? err.message : '登录失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api.verifyMfa(mfaChallenge, mfaCode);
      completeLogin(res.mfa_used_recovery, res.recovery_codes_remaining);
    } catch (err) {
      setMfaCode('');
      if (err instanceof ApiError && err.code === 'mfa_challenge_expired') {
        setMfaChallenge('');
      }
      setError(err instanceof ApiError ? err.message : '二步验证失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-dvh flex items-center justify-center overflow-hidden px-4 py-8 sm:px-6 sm:py-12 safe-top safe-bottom">
      {/* Ambient Meridian Warm Parchment Wash */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-36 left-1/2 -translate-x-1/2 h-[380px] w-[720px] rounded-full blur-3xl opacity-65"
        style={{
          background: 'radial-gradient(circle, var(--accent-soft) 0%, transparent 72%)',
        }}
      />

      {/* Corner Theme Switcher */}
      <div className="absolute top-4 right-4 sm:top-6 sm:right-6 z-20 safe-top">
        <IconButton
          size="md"
          label={resolvedTheme === 'dark' ? '切换至浅色模式' : '切换至深色模式'}
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          className="rounded-full bg-[var(--surface)]"
          style={{
            boxShadow: 'inset 0 0 0 1px var(--border), var(--shadow-control)',
          }}
        >
          {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </IconButton>
      </div>

      <div className="anim-page relative z-10 w-full max-w-[960px] grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-stretch">
        {/* ==================== Left Brand & Architecture Showcase ==================== */}
        <section className="hero-surface lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            {/* Brand Lockup */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <BrandMark size={42} />
                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-[18px] font-bold tracking-tight">Folio</span>
                    <span className="font-editorial italic text-[17px]" style={{ color: 'var(--accent)' }}>
                      Meridian Ledger
                    </span>
                  </div>
                  <div className="eyebrow mt-0.5">Private Cross-Border Equity Ledger</div>
                </div>
              </div>
            </div>

            <div className="space-y-3 pt-1">
              <h1 className="editorial-display text-[26px] sm:text-[32px] lg:text-[34px] font-semibold tracking-[-0.025em] leading-[1.18]">
                个人跨境美股资产账本与风控执行终端
              </h1>
              <p className="text-[13px] sm:text-[14px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                聚合 Charles Schwab 整股与 IBKR 碎股双券商权威账本，融合全时段实时行情、ETF X-Ray 底层穿透、HIFO 税务批次归因以及默认关闭的多层风控现货委托护栏。
              </p>
            </div>

            {/* Key Capability Hairline Strip (de-cardified) */}
            <div
              className="grid grid-cols-3 pt-4"
              style={{ borderTop: '1px solid var(--border)' }}
            >
              {[
                { label: '多券商协同', value: 'Schwab + IBKR', sub: '整股与碎股兼容' },
                { label: '税务批次引擎', value: 'HIFO 默认', sub: 'TWR 净值归因' },
                { label: '会话安全护盾', value: 'Argon2id + MFA', sub: 'TOTP 二步认证' },
              ].map((m, idx) => (
                <div
                  key={m.label}
                  className={`min-w-0 ${idx > 0 ? 'pl-3.5 sm:pl-4' : 'pr-2'}`}
                  style={{ borderLeft: idx > 0 ? '1px solid var(--border)' : undefined }}
                >
                  <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                    {m.label}
                  </div>
                  <div className="text-[13.5px] sm:text-[14.5px] font-semibold tracking-tight mt-0.5 truncate">
                    {m.value}
                  </div>
                  <div className="hidden sm:block text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                    {m.sub}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Security & Sandbox Highlights (hairline ledger rows) */}
          <div className="hidden sm:block divide-y border-t pt-2">
            {[
              {
                icon: <Lock className="h-3.5 w-3.5" />,
                text: 'Argon2id 密码验证 + 可吊销 HttpOnly Cookie 会话',
              },
              {
                icon: <Layers className="h-3.5 w-3.5" />,
                text: '规范化分账户账本、报价覆盖率护盾与 TWR 绩效分析',
              },
              {
                icon: <ShieldCheck className="h-3.5 w-3.5" />,
                text: '支持访客免登录只读演示沙盒，不暴露个人真实持仓',
              },
            ].map((item) => (
              <div
                key={item.text}
                className="flex items-center gap-3 py-2.5 text-[12.5px]"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
              >
                <span style={{ color: 'var(--accent)' }}>{item.icon}</span>
                <span>{item.text}</span>
              </div>
            ))}
          </div>
        </section>

        {/* ==================== Right Sign-In Card ==================== */}
        <section className="card-surface lg:col-span-5 p-6 sm:p-8 flex flex-col justify-center">
          <div className="mb-6 space-y-1.5">
            <Badge tone="accent" dot>
              {mfaChallenge ? 'TOTP 双因素认证 (MFA)' : '管理员身份认证'}
            </Badge>
            <h2 className="text-[22px] sm:text-[24px] font-bold tracking-tight pt-1">
              {mfaChallenge ? '输入二次验证码' : '登录个人账本'}
            </h2>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {mfaChallenge
                ? useRecovery
                  ? '输入任意一枚未使用的一次性恢复码（XXXX-XXXX-XXXX）以完成身份核验'
                  : '打开身份验证器 App，输入当前 6 位动态验证码以解锁真实账本'
                : '输入管理员凭据以解锁真实持仓账本、实时同步与委托通道'}
            </p>
          </div>

          {error && (
            <AlertBanner tone="danger" className="anim-pop mb-4">
              {error}
            </AlertBanner>
          )}

          {mfaChallenge ? (
            <form method="post" onSubmit={handleMfaSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="login-mfa-code"
                  className="block text-xs font-semibold"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {useRecovery ? '一次性恢复码' : '6 位动态验证码'}
                </label>
                <div className="relative">
                  <KeyRound
                    className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4"
                    style={{ color: 'var(--text-muted)' }}
                  />
                  <input
                    id="login-mfa-code"
                    type="text"
                    inputMode={useRecovery ? 'text' : 'numeric'}
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={16}
                    required
                    placeholder={useRecovery ? 'XXXX-XXXX-XXXX' : '000000'}
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    className="field h-11 pl-10 pr-3.5 text-sm mono tracking-widest font-semibold"
                  />
                </div>
              </div>

              <div className="pt-1 space-y-2.5">
                <Button type="submit" variant="primary" size="lg" block loading={loading}>
                  <span>完成验证并登录</span>
                  {!loading && <ArrowRight className="h-4 w-4" />}
                </Button>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setUseRecovery((v) => !v);
                      setMfaCode('');
                      setError('');
                    }}
                    className="font-medium cursor-pointer hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    {useRecovery ? '改用 6 位验证器动态码' : '丢失验证器？使用一次性恢复码'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMfaChallenge('');
                      setMfaCode('');
                      setError('');
                    }}
                    className="inline-flex items-center gap-1 cursor-pointer hover:underline"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> 返回重输密码
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <form method="post" onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="login-user"
                className="block text-xs font-semibold"
                style={{ color: 'var(--text-secondary)' }}
              >
                用户名
              </label>
              <div className="relative">
                <User
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  id="login-user"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={128}
                  required
                  placeholder="输入管理员账号"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="field h-11 pl-10 pr-3.5 text-sm"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="login-pass"
                className="block text-xs font-semibold"
                style={{ color: 'var(--text-secondary)' }}
              >
                密码
              </label>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  id="login-pass"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  maxLength={256}
                  required
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="field h-11 pl-10 pr-11 text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="press absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-8 w-8 items-center justify-center rounded-lg cursor-pointer hover:bg-[var(--surface-hover)]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="pt-1">
              <Button type="submit" variant="primary" size="lg" block loading={loading}>
                <span>登录进入驾驶舱</span>
                {!loading && <ArrowRight className="h-4 w-4" />}
              </Button>
            </div>
          </form>
          )}

          {publicDemo && (
            <div className="mt-6 pt-5 space-y-3" style={{ borderTop: '1px solid var(--border)' }}>
              <div className="flex items-center justify-center gap-1.5 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                <span>无需账号也可体验只读双券商演示沙盒与自定义布局</span>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="md"
                block
                disabled={loading}
                onClick={async () => {
                  await api.logout().catch(() => {});
                  clearCachedState();
                  clearOwnerWorkspaceCache();
                  clearLogoMemoryCache();
                  clearPersistedDrawings();
                  setAccountScope('ALL');
                  try {
                    window.localStorage.removeItem('folio.accountScope');
                  } catch {
                    // ignore storage errors
                  }
                  if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
                    void caches.delete('folio-logos-v1').catch(() => {});
                  }
                  qc.clear();
                  navigate('/cockpit', { replace: true });
                }}
              >
                <Eye className="h-4 w-4" /> 以访客演示模式浏览
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
