import React from 'react';
import { EyeOff, Palette, Sparkles, TrendingUp, Type } from 'lucide-react';
import {
  usePreferences,
  type AccentPreset,
  type SurfaceSkin,
  type ThemeMode,
  type UpDownMode,
} from '../../context/PreferencesContext';
import { SectionHeader, SegmentedControl, Switch } from '../ui/Primitives';

export type SettingIconTone = 'accent' | 'info' | 'success' | 'warning' | 'danger' | 'neutral';

export const SETTING_ICON_TONE_STYLE: Record<SettingIconTone, React.CSSProperties> = {
  accent: { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' },
  info: { backgroundColor: 'var(--status-info-soft)', color: 'var(--status-info)' },
  success: { backgroundColor: 'var(--status-success-soft)', color: 'var(--status-success)' },
  warning: { backgroundColor: 'var(--status-warning-soft)', color: 'var(--status-warning)' },
  danger: { backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' },
  neutral: { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' },
};

export const SettingsGroup: React.FC<{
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

export const SettingRow: React.FC<{
  icon?: React.ReactNode;
  tone?: SettingIconTone;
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
          style={SETTING_ICON_TONE_STYLE[tone]}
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

interface SkinOption {
  id: SurfaceSkin;
  label: string;
  sublabel: string;
  bg: string;
  surface: string;
  ink: string;
  border: string;
  modeTag: '浅' | '深';
}

const SURFACE_SKINS: SkinOption[] = [
  {
    id: 'paper',
    label: '暖纸 Paper',
    sublabel: '瑞士私行暖白',
    bg: '#f7f6f2',
    surface: '#ffffff',
    ink: '#171614',
    border: '#ddd8ce',
    modeTag: '浅',
  },
  {
    id: 'porcelain',
    label: '瓷白 Porcelain',
    sublabel: '清冷玉瓷银灰',
    bg: '#f5f7fa',
    surface: '#ffffff',
    ink: '#0f172a',
    border: '#d5dde7',
    modeTag: '浅',
  },
  {
    id: 'graphite',
    label: '深石墨 Graphite',
    sublabel: '温润曜石炭黑',
    bg: '#0e0e0d',
    surface: '#151412',
    ink: '#f4f1ea',
    border: '#2c2a26',
    modeTag: '深',
  },
  {
    id: 'midnight',
    label: '午夜蓝 Midnight',
    sublabel: '深海量化终端',
    bg: '#0b1120',
    surface: '#111827',
    ink: '#f1f5f9',
    border: '#24324d',
    modeTag: '深',
  },
];

const ACCENT_PRESETS: Array<{ id: AccentPreset; label: string; swatchLight: string; swatchDark: string }> = [
  { id: 'bronze', label: '古铜金', swatchLight: '#8a5d24', swatchDark: '#d9a760' },
  { id: 'obsidian', label: '炭墨', swatchLight: '#3f3b36', swatchDark: '#d4cfc7' },
  { id: 'cobalt', label: '钴蓝', swatchLight: '#2457a6', swatchDark: '#60a5fa' },
  { id: 'emerald', label: '翡翠', swatchLight: '#0f766e', swatchDark: '#2dd4bf' },
];

export const SettingsAppearanceSection: React.FC = () => {
  const {
    theme,
    resolvedTheme,
    setTheme,
    activeSkin,
    setSurfaceSkin,
    accentPreset,
    setAccentPreset,
    editorialSerif,
    setEditorialSerif,
    updown,
    setUpdown,
    privacy,
    setPrivacy,
  } = usePreferences();

  return (
    <SettingsGroup
      title="外观与市场配色"
      description="4 套精选底色皮肤与强调色，行情涨跌色与系统告警完全解耦"
    >
      <SettingRow
        icon={<Palette className="h-4 w-4" />}
        tone="accent"
        label="明暗模式"
        desc="浅色 / 深色 / 跟随操作系统自动切换"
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
        icon={<Sparkles className="h-4 w-4" />}
        tone="accent"
        label="精选底色皮肤"
        desc="浅色与深色各提供 2 套高对比材质表面，点击即刻切换并记忆"
        stackControl
      >
        <div
          className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-0.5"
          role="radiogroup"
          aria-label="精选底色皮肤"
          data-testid="surface-skin-picker"
        >
          {SURFACE_SKINS.map((skin) => {
            const active = activeSkin === skin.id;
            return (
              <button
                key={skin.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-skin-option={skin.id}
                onClick={() => setSurfaceSkin(skin.id)}
                className="press flex flex-col gap-1.5 rounded-[10px] p-2.5 text-left cursor-pointer transition-all"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--surface-raised)',
                        boxShadow: 'inset 0 0 0 1.5px var(--accent)',
                      }
                    : {
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }
                }
              >
                <div
                  className="h-9 w-full rounded-[6px] p-1.5 flex items-end justify-between"
                  style={{
                    backgroundColor: skin.bg,
                    boxShadow: `inset 0 0 0 1px ${skin.border}`,
                  }}
                >
                  <div
                    className="h-4 w-8 rounded-[4px] flex items-center px-1 gap-0.5"
                    style={{
                      backgroundColor: skin.surface,
                      boxShadow: `inset 0 0 0 1px ${skin.border}`,
                    }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: skin.ink }} />
                    <span className="h-1 w-3 rounded-full opacity-45" style={{ backgroundColor: skin.ink }} />
                  </div>
                  <span
                    className="text-[9px] font-bold px-1 py-0.5 rounded-[4px] leading-none"
                    style={{
                      backgroundColor: skin.surface,
                      color: skin.ink,
                      boxShadow: `inset 0 0 0 1px ${skin.border}`,
                    }}
                  >
                    {skin.modeTag}
                  </span>
                </div>
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold leading-tight truncate" style={{ color: 'var(--text)' }}>
                    {skin.label}
                  </div>
                  <div className="text-[10.5px] leading-tight mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                    {skin.sublabel}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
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
          {ACCENT_PRESETS.map((preset) => {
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
                  style={{
                    backgroundColor: resolvedTheme === 'dark' ? preset.swatchDark : preset.swatchLight,
                    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--text) 16%, transparent)',
                  }}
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
  );
};
