import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, AlertTriangle, Eye } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { Button } from '../components/ui/Primitives';

export const LoginPage: React.FC<{ publicDemo?: boolean }> = ({ publicDemo = true }) => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = usePreferences();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.login(username, password);
      await qc.invalidateQueries();
      toast('登录成功，欢迎回到 Folio', 'success');
      navigate('/overview', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '登录失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-4xl grid grid-cols-1 md:grid-cols-12 card-surface overflow-hidden">
        {/* Left Editorial Brand Column */}
        <div
          className="md:col-span-6 p-8 flex flex-col justify-between gap-6"
          style={{ backgroundColor: 'var(--surface-subtle)', borderRight: '1px solid var(--border)' }}
        >
          <div>
            <div className="flex items-center gap-2.5 mb-6">
              <span
                className="flex h-9 w-9 items-center justify-center rounded-xl text-sm font-bold text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                FL
              </span>
              <div>
                <div className="text-base font-bold tracking-tight">Folio · Meridian Ledger</div>
                <div className="text-[11px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  Personal Cross-Border Cockpit
                </div>
              </div>
            </div>

            <h1 className="text-2xl font-bold tracking-tight leading-snug">
              个人跨境美股资产账本与风控执行终端
            </h1>
            <p className="mt-3 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              以 Charles Schwab 多账户持仓与现金为权威账本，结合 moomoo 全时段行情、ETF X-Ray 底层穿透、风险回撤归因以及默认关闭的多层风控现货委托护栏。
            </p>
          </div>

          <ul className="space-y-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <li>• Argon2id 密码验证 + 可吊销 HttpOnly Cookie 会话</li>
            <li>• 规范化分账户账本、报价覆盖率护盾与 TWR 绩效分析</li>
            <li>• 支持访客免登录只读演示沙盒，不暴露个人真实持仓</li>
          </ul>
        </div>

        {/* Right Unified Sign-In Form */}
        <div className="md:col-span-6 p-8 flex flex-col justify-center">
          <div className="mb-6">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold mb-1" style={{ color: 'var(--accent)' }}>
              <Lock className="h-3.5 w-3.5" /> 管理员身份认证
            </div>
            <h2 className="text-xl font-bold">登录个人账本</h2>
          </div>

          {error && (
            <div
              className="mb-4 flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-xs"
              style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-user" className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                用户名
              </label>
              <input
                id="login-user"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="h-10 w-full rounded-xl px-3.5 text-sm outline-none"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
              />
            </div>

            <div>
              <label htmlFor="login-pass" className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                密码
              </label>
              <input
                id="login-pass"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-10 w-full rounded-xl px-3.5 text-sm outline-none"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
              />
            </div>

            <Button type="submit" variant="primary" loading={loading} className="w-full h-10">
              登录进入驾驶舱
            </Button>
          </form>

          {publicDemo && (
            <div className="mt-5 pt-5 text-center" style={{ borderTop: '1px solid var(--border)' }}>
              <Button
                type="button"
                variant="secondary"
                className="w-full"
                onClick={async () => {
                  await api.logout().catch(() => {});
                  await qc.invalidateQueries();
                  navigate('/overview', { replace: true });
                }}
              >
                <Eye className="h-4 w-4" /> 以访客演示模式浏览
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
