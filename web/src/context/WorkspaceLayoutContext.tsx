import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import type { SessionInfo } from '../types/api';
import { safeExternalUrl, safeInternalRoute } from '../utils/url';

export type PageKey = 'cockpit' | 'portfolio' | 'research' | 'ledger' | 'radar';
export type DensityMode = 'compact' | 'comfortable' | 'spacious';
export type CanvasWidthMode = 'standard' | 'wide' | 'full';
export type FontScaleMode = 'sm' | 'md' | 'lg';
export type WidgetSpan = 3 | 4 | 5 | 6 | 7 | 8 | 9 | 12;
export type WidgetSizePreset = 'auto' | 'sm' | 'md' | 'lg' | 'xl';
export type WidgetAccent = 'none' | 'blue' | 'emerald' | 'amber' | 'rose';
export type LayoutPresetId = 'balanced' | 'chart_focus' | 'compact_trader' | 'income_dividend';

export type BuiltinWidgetType =
  // Cockpit & Shared
  | 'kpi_ribbon'
  | 'equity_curve'
  | 'margin_health'
  | 'catalysts'
  | 'heatmap'
  | 'movers'
  | 'recent_orders'
  | 'allocation_donut'
  | 'dividend_bars'
  | 'top_holdings'
  | 'portfolio_pulse'
  | 'pnl_attribution'
  // Portfolio
  | 'portfolio_holdings'
  | 'portfolio_allocation'
  | 'portfolio_sectors'
  | 'portfolio_xray_stocks'
  | 'portfolio_orders'
  // Research
  | 'research_chart'
  | 'research_orderbook'
  | 'research_position'
  | 'research_analysis'
  | 'research_profile'
  // Radar
  | 'radar_news'
  | 'radar_movers'
  | 'radar_spx'
  | 'radar_watchlist'
  | 'radar_calendar'
  // Ledger
  | 'ledger_kpis'
  | 'ledger_realized'
  | 'ledger_open_lots'
  | 'ledger_transactions'
  | 'ledger_dividends';

export type CustomWidgetType =
  | 'custom_watchlist'
  | 'custom_checklist'
  | 'custom_memo'
  | 'custom_goal'
  | 'custom_shortcuts';

export type WidgetType = BuiltinWidgetType | CustomWidgetType;

const VALID_SPAN_LIST: WidgetSpan[] = [3, 4, 5, 6, 7, 8, 9, 12];

const WIDGET_MIN_SPAN: Partial<Record<WidgetType, WidgetSpan>> = {
  // Multi-column full-width tables & flagship panels must never be crushed into narrow columns
  portfolio_holdings: 12,
  portfolio_xray_stocks: 12,
  portfolio_orders: 12,
  radar_watchlist: 12,
  ledger_kpis: 12,
  ledger_realized: 12,
  ledger_open_lots: 12,
  ledger_transactions: 12,
  research_analysis: 12,
  kpi_ribbon: 12,
  // Wide chart & primary table widgets
  equity_curve: 8,
  research_chart: 6,
  top_holdings: 6,
  radar_news: 6,
  ledger_dividends: 6,
  research_profile: 5,
  // Compact Bento cards
  research_position: 4,
  heatmap: 4,
  movers: 4,
  radar_movers: 4,
  radar_spx: 4,
  allocation_donut: 4,
  portfolio_allocation: 4,
  portfolio_sectors: 4,
  dividend_bars: 4,
  margin_health: 4,
  catalysts: 4,
  recent_orders: 4,
  radar_calendar: 4,
  portfolio_pulse: 4,
  pnl_attribution: 4,
};

export function getWidgetMinSpan(type: WidgetType): WidgetSpan {
  return WIDGET_MIN_SPAN[type] ?? 3;
}

export function clampWidgetSpan(type: WidgetType, span: number): WidgetSpan {
  const minSpan = getWidgetMinSpan(type);
  const clampedRaw = Math.max(minSpan, Math.min(12, Math.round(span)));
  let best: WidgetSpan = minSpan;
  let minDist = Infinity;
  for (const s of VALID_SPAN_LIST) {
    if (s < minSpan) continue;
    const d = Math.abs(s - clampedRaw);
    if (d < minDist) {
      minDist = d;
      best = s;
    }
  }
  return best;
}

export interface WidgetInstance {
  id: string;
  type: WidgetType;
  title?: string;
  subtitle?: string;
  span: WidgetSpan;
  size: WidgetSizePreset;
  customHeight?: number | null;
  collapsed?: boolean;
  accent?: WidgetAccent;
  config?: Record<string, unknown>;
}

export interface NavItemConfig {
  id: PageKey;
  to: string;
  label: string;
  shortLabel: string;
  enabled: boolean;
}

export type KpiMetricKey =
  | 'total_assets'
  | 'day_pl'
  | 'unrealized_pl'
  | 'realized_pl'
  | 'cash_bp'
  | 'beta_yield'
  | 'holding_count'
  | 'cash_ratio';

export interface KpiCardConfig {
  key: KpiMetricKey;
  label: string;
  enabled: boolean;
}

export interface TopBarFeatures {
  showMarketIndices: boolean;
  showAccountScope: boolean;
  showSseBadge: boolean;
  showQuickTrade: boolean;
}

export interface WorkspaceAppearance {
  density: DensityMode;
  canvasWidth: CanvasWidthMode;
  sidebarWidth: number;
  fontScale: FontScaleMode;
}

export interface WorkspaceFeatures {
  navItems: NavItemConfig[];
  topBar: TopBarFeatures;
  cockpitKpis: KpiCardConfig[];
}

export interface WorkspaceLayoutState {
  version: number;
  activePreset: LayoutPresetId | 'custom';
  appearance: WorkspaceAppearance;
  features: WorkspaceFeatures;
  pages: Record<PageKey, WidgetInstance[]>;
}

export type { WidgetCatalogMeta } from './workspaceLayoutCatalog';

const VALID_WIDGET_TYPES = new Set<WidgetType>([
  'kpi_ribbon',
  'equity_curve',
  'margin_health',
  'catalysts',
  'heatmap',
  'movers',
  'recent_orders',
  'allocation_donut',
  'dividend_bars',
  'top_holdings',
  'portfolio_pulse',
  'pnl_attribution',
  'portfolio_holdings',
  'portfolio_allocation',
  'portfolio_sectors',
  'portfolio_xray_stocks',
  'portfolio_orders',
  'research_chart',
  'research_orderbook',
  'research_position',
  'research_analysis',
  'research_profile',
  'radar_news',
  'radar_movers',
  'radar_spx',
  'radar_watchlist',
  'radar_calendar',
  'ledger_kpis',
  'ledger_realized',
  'ledger_open_lots',
  'ledger_transactions',
  'ledger_dividends',
  'custom_watchlist',
  'custom_checklist',
  'custom_memo',
  'custom_goal',
  'custom_shortcuts',
]);

export const DEFAULT_NAV_ITEMS: NavItemConfig[] = [
  { id: 'cockpit', to: '/cockpit', label: '驾驶舱', shortLabel: '驾驶舱', enabled: true },
  { id: 'portfolio', to: '/portfolio', label: '持仓组合', shortLabel: '持仓', enabled: true },
  { id: 'research', to: '/research', label: '个股投研', shortLabel: '投研', enabled: true },
  { id: 'ledger', to: '/ledger', label: '账本与分红', shortLabel: '账本', enabled: true },
  { id: 'radar', to: '/radar', label: '市场雷达', shortLabel: '雷达', enabled: true },
];

export const DEFAULT_COCKPIT_KPIS: KpiCardConfig[] = [
  { key: 'total_assets', label: '总净资产', enabled: true },
  { key: 'day_pl', label: '当日盈亏', enabled: true },
  { key: 'unrealized_pl', label: '未实现浮盈', enabled: true },
  { key: 'realized_pl', label: '已实现盈亏', enabled: true },
  { key: 'cash_bp', label: '现金 & 可用购买力', enabled: true },
  { key: 'beta_yield', label: '组合 Beta / 股息率', enabled: true },
  { key: 'holding_count', label: '持仓标的数', enabled: false },
  { key: 'cash_ratio', label: '现金安全垫占比', enabled: false },
];

export const DEFAULT_APPEARANCE: WorkspaceAppearance = {
  density: 'comfortable',
  canvasWidth: 'wide',
  sidebarWidth: 216,
  fontScale: 'md',
};

export const DEFAULT_FEATURES: WorkspaceFeatures = {
  navItems: DEFAULT_NAV_ITEMS,
  topBar: {
    showMarketIndices: true,
    showAccountScope: true,
    showSseBadge: true,
    showQuickTrade: true,
  },
  cockpitKpis: DEFAULT_COCKPIT_KPIS,
};

export function buildPresetPages(preset: LayoutPresetId): Record<PageKey, WidgetInstance[]> {
  // Portfolio: 12 | 6+6 | 12 | 12 | 12 — aligned equal-height Bento rows without forced span overrides
  const basePortfolio: WidgetInstance[] = [
    { id: 'pf-holdings', type: 'portfolio_holdings', span: 12, size: 'auto' },
    { id: 'pf-alloc', type: 'portfolio_allocation', span: 6, size: 'auto' },
    { id: 'pf-sectors', type: 'portfolio_sectors', span: 6, size: 'auto', config: { itemLimit: 10 } },
    { id: 'pf-xray', type: 'portfolio_xray_stocks', span: 12, size: 'auto', config: { itemLimit: 20 } },
    { id: 'pf-div', type: 'dividend_bars', span: 12, size: 'md' },
    { id: 'pf-orders', type: 'portfolio_orders', span: 12, size: 'auto' },
  ];

  // Research: 8+4 (or 9+3) equal-height terminal | 5+7 | 12
  const baseResearch: WidgetInstance[] = [
    {
      id: 'res-chart',
      type: 'research_chart',
      span: preset === 'chart_focus' ? 9 : 8,
      size: preset === 'chart_focus' ? 'xl' : 'lg',
    },
    {
      id: 'res-book',
      type: 'research_orderbook',
      span: preset === 'chart_focus' ? 3 : 4,
      size: 'auto',
    },
    { id: 'res-pos', type: 'research_position', span: 5, size: 'auto' },
    { id: 'res-profile', type: 'research_profile', span: 7, size: 'auto' },
    { id: 'res-analysis', type: 'research_analysis', span: 12, size: 'auto' },
  ];

  // Radar: 6+6 | 12 | 7+5
  const baseRadar: WidgetInstance[] = [
    { id: 'rad-movers', type: 'radar_movers', span: 6, size: 'auto', config: { itemLimit: 8 } },
    { id: 'rad-spx', type: 'radar_spx', span: 6, size: 'auto', config: { itemLimit: 4 } },
    { id: 'rad-watch', type: 'radar_watchlist', span: 12, size: 'auto' },
    { id: 'rad-news', type: 'radar_news', span: 7, size: 'auto', config: { itemLimit: 6 } },
    { id: 'rad-cal', type: 'radar_calendar', span: 5, size: 'auto' },
  ];

  // Ledger: 12 | 12 | 12 | 7+5 | 12 — side-by-side dividend ledger + 12M cashflow bar chart
  const baseLedger: WidgetInstance[] = [
    { id: 'led-kpis', type: 'ledger_kpis', span: 12, size: 'auto' },
    { id: 'led-realized', type: 'ledger_realized', span: 12, size: 'auto' },
    { id: 'led-lots', type: 'ledger_open_lots', span: 12, size: 'auto' },
    { id: 'led-div', type: 'ledger_dividends', span: 7, size: 'auto' },
    { id: 'led-divbars', type: 'dividend_bars', span: 5, size: 'md' },
    { id: 'led-tx', type: 'ledger_transactions', span: 12, size: 'auto' },
  ];

  if (preset === 'chart_focus') {
    return {
      cockpit: [
        {
          id: 'ck-curve',
          type: 'equity_curve',
          span: 12,
          size: 'xl',
          config: { compactHero: false, showSubChart: false, showAttribution: false },
        },
        { id: 'ck-heatmap', type: 'heatmap', span: 8, size: 'lg' },
        { id: 'ck-movers', type: 'movers', span: 4, size: 'auto', config: { itemLimit: 6 } },
        { id: 'ck-margin', type: 'margin_health', span: 4, size: 'auto' },
        { id: 'ck-cat', type: 'catalysts', span: 4, size: 'auto', config: { itemLimit: 6 } },
        { id: 'ck-orders', type: 'recent_orders', span: 4, size: 'auto', config: { itemLimit: 5 } },
      ],
      portfolio: basePortfolio,
      research: baseResearch,
      radar: baseRadar,
      ledger: baseLedger,
    };
  }

  if (preset === 'compact_trader') {
    return {
      cockpit: [
        {
          id: 'ck-curve',
          type: 'equity_curve',
          span: 8,
          size: 'md',
          config: { compactHero: false, showSubChart: false, showAttribution: false },
        },
        { id: 'ck-movers', type: 'movers', span: 4, size: 'auto', config: { itemLimit: 6 } },
        { id: 'ck-heatmap', type: 'heatmap', span: 6, size: 'md' },
        { id: 'ck-top', type: 'top_holdings', span: 6, size: 'auto', config: { itemLimit: 8 } },
        { id: 'ck-margin', type: 'margin_health', span: 6, size: 'auto' },
        { id: 'ck-orders', type: 'recent_orders', span: 6, size: 'auto', config: { itemLimit: 6 } },
      ],
      portfolio: basePortfolio,
      research: baseResearch,
      radar: baseRadar,
      ledger: baseLedger,
    };
  }

  if (preset === 'income_dividend') {
    return {
      cockpit: [
        {
          id: 'ck-curve',
          type: 'equity_curve',
          span: 12,
          size: 'md',
          config: { compactHero: false, showSubChart: false, showAttribution: false },
        },
        { id: 'ck-div', type: 'dividend_bars', span: 7, size: 'lg' },
        { id: 'ck-alloc', type: 'allocation_donut', span: 5, size: 'auto' },
        { id: 'ck-top', type: 'top_holdings', span: 8, size: 'auto', config: { itemLimit: 8 } },
        { id: 'ck-cat', type: 'catalysts', span: 4, size: 'auto', config: { itemLimit: 8 } },
        { id: 'ck-margin', type: 'margin_health', span: 6, size: 'auto' },
        { id: 'ck-orders', type: 'recent_orders', span: 6, size: 'auto', config: { itemLimit: 5 } },
      ],
      portfolio: basePortfolio,
      research: baseResearch,
      radar: baseRadar,
      ledger: baseLedger,
    };
  }

  // Default: 'balanced' — Meridian Editorial Private Bank Cockpit (6 focused cards across 4 full 12-col rows):
  // 12 | 7+5 | 8+4 | 12 (Additional widgets like catalysts, margin_health, recent_orders remain in Catalog & Presets)
  return {
    cockpit: [
      {
        id: 'ck-curve',
        type: 'equity_curve',
        span: 12,
        size: 'md',
        config: { compactHero: false, showSubChart: false, showAttribution: false },
      },
      { id: 'ck-pnl', type: 'pnl_attribution', span: 7, size: 'auto', config: { itemLimit: 4 } },
      { id: 'ck-pulse', type: 'portfolio_pulse', span: 5, size: 'auto' },
      { id: 'ck-top', type: 'top_holdings', span: 8, size: 'auto', config: { itemLimit: 8 } },
      { id: 'ck-alloc', type: 'allocation_donut', span: 4, size: 'auto' },
      { id: 'ck-heatmap', type: 'heatmap', span: 12, size: 'md' },
    ],
    portfolio: basePortfolio,
    research: baseResearch,
    radar: baseRadar,
    ledger: baseLedger,
  };
}

export const LAYOUT_PRESETS: Array<{ id: LayoutPresetId; label: string; desc: string; density: DensityMode }> = [
  { id: 'balanced', label: '均衡全景', desc: 'Meridian 总资产曲线 + 今日盈亏归因、核心重仓、分布与组合脉搏', density: 'comfortable' },
  { id: 'chart_focus', label: '大图沉浸', desc: '12 列全展净值曲线 + 放大版热力图与 9/3 宽幅 K 线', density: 'comfortable' },
  { id: 'compact_trader', label: '高密盯盘', desc: '8/4 净值与异动首屏 + 紧凑间距、热力图、重仓与委托', density: 'compact' },
  { id: 'income_dividend', label: '股息现金流', desc: '突出总资产净值曲线、12 个月派息柱图、配置与除息日历', density: 'comfortable' },
];

const LAYOUT_SCHEMA_VERSION = 9;

export function buildDefaultState(): WorkspaceLayoutState {
  return {
    version: LAYOUT_SCHEMA_VERSION,
    activePreset: 'balanced',
    appearance: { ...DEFAULT_APPEARANCE },
    features: {
      navItems: DEFAULT_NAV_ITEMS.map((n) => ({ ...n })),
      topBar: { ...DEFAULT_FEATURES.topBar },
      cockpitKpis: DEFAULT_COCKPIT_KPIS.map((k) => ({ ...k })),
    },
    pages: buildPresetPages('balanced'),
  };
}

const STORAGE_KEY = 'folio.workspace.layout.v1';

const DEMO_STORAGE_KEY = 'folio.workspace.layout.demo.v4';
const MAX_IMPORT_JSON_BYTES = 128 * 1024;
const ALLOWED_SHORTCUT_ACTIONS = new Set(['action:sync', 'action:trade', 'action:privacy', 'action:theme']);

export function clearOwnerWorkspaceCache() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    sessionStorage.removeItem(DEMO_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function sanitizeWidgetConfig(type: WidgetType, raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = v;
  }

  if (type === 'custom_watchlist' && Array.isArray(out.symbols)) {
    out.symbols = out.symbols
      .slice(0, 50)
      .map((s) => String(s).trim().toUpperCase().replace(/[^A-Z0-9.-]/g, '').slice(0, 12))
      .filter(Boolean);
  }
  if (type === 'custom_checklist' && Array.isArray(out.items)) {
    out.items = out.items
      .filter((x) => x && typeof x === 'object')
      .slice(0, 40)
      .map((x, idx) => {
        const it = x as Record<string, unknown>;
        return {
          id: String(it.id || `item-${idx}`).slice(0, 48),
          text: String(it.text || '').slice(0, 200),
          done: Boolean(it.done),
        };
      });
  }
  if (type === 'custom_memo' && typeof out.content === 'string') {
    out.content = out.content.slice(0, 8000);
  }
  if (type === 'custom_goal') {
    if (typeof out.note === 'string') out.note = out.note.slice(0, 160);
    if (out.target !== undefined) {
      const n = Number(out.target);
      out.target = Number.isFinite(n) && n > 0 ? Math.min(n, 1e12) : 250000;
    }
  }
  if (type === 'custom_shortcuts' && Array.isArray(out.links)) {
    out.links = out.links
      .filter((x) => x && typeof x === 'object')
      .slice(0, 24)
      .map((x, idx) => {
        const lnk = x as Record<string, unknown>;
        const kind = lnk.kind === 'external' || lnk.kind === 'action' ? lnk.kind : 'route';
        const rawTarget = String(lnk.target || '');
        const safeTarget =
          kind === 'external'
            ? (safeExternalUrl(rawTarget) ?? '')
            : kind === 'action'
              ? ALLOWED_SHORTCUT_ACTIONS.has(rawTarget)
                ? rawTarget
                : ''
              : safeInternalRoute(rawTarget, '');
        return {
          id: String(lnk.id || `lnk-${idx}`).slice(0, 48),
          label: String(lnk.label || '快捷入口').slice(0, 48),
          kind,
          target: safeTarget,
        };
      })
      .filter((lnk) => Boolean(lnk.target));
  }
  return out;
}

export const MAX_WIDGETS_PER_PAGE = 30;

function sanitizeState(raw: unknown): WorkspaceLayoutState {
  const fallback = buildDefaultState();
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Partial<WorkspaceLayoutState>;

  const density: DensityMode =
    obj.appearance?.density && ['compact', 'comfortable', 'spacious'].includes(obj.appearance.density)
      ? obj.appearance.density
      : fallback.appearance.density;
  const canvasWidth: CanvasWidthMode =
    obj.appearance?.canvasWidth && ['standard', 'wide', 'full'].includes(obj.appearance.canvasWidth)
      ? obj.appearance.canvasWidth
      : fallback.appearance.canvasWidth;
  const fontScale: FontScaleMode =
    obj.appearance?.fontScale && ['sm', 'md', 'lg'].includes(obj.appearance.fontScale)
      ? obj.appearance.fontScale
      : fallback.appearance.fontScale;
  const sidebarWidth =
    typeof obj.appearance?.sidebarWidth === 'number' && Number.isFinite(obj.appearance.sidebarWidth)
      ? Math.max(200, Math.min(300, Math.round(obj.appearance.sidebarWidth)))
      : fallback.appearance.sidebarWidth;

  // Merge nav items ensuring all 5 known routes exist
  const savedNavs = Array.isArray(obj.features?.navItems) ? obj.features.navItems : [];
  const navMap = new Map<PageKey, NavItemConfig>();
  const orderedNavs: NavItemConfig[] = [];
  for (const sn of savedNavs) {
    const def = DEFAULT_NAV_ITEMS.find((d) => d.id === sn?.id);
    if (def && !navMap.has(def.id)) {
      const merged: NavItemConfig = {
        ...def,
        label: typeof sn.label === 'string' && sn.label.trim() ? sn.label.trim() : def.label,
        shortLabel: typeof sn.shortLabel === 'string' && sn.shortLabel.trim() ? sn.shortLabel.trim() : def.shortLabel,
        enabled: typeof sn.enabled === 'boolean' ? sn.enabled : true,
      };
      navMap.set(def.id, merged);
      orderedNavs.push(merged);
    }
  }
  for (const def of DEFAULT_NAV_ITEMS) {
    if (!navMap.has(def.id)) orderedNavs.push({ ...def });
  }
  if (!orderedNavs.some((n) => n.enabled)) {
    orderedNavs[0].enabled = true;
  }

  // Merge KPI configs
  const savedKpis = Array.isArray(obj.features?.cockpitKpis) ? obj.features.cockpitKpis : [];
  const kpiSeen = new Set<KpiMetricKey>();
  const mergedKpis: KpiCardConfig[] = [];
  for (const sk of savedKpis) {
    const def = DEFAULT_COCKPIT_KPIS.find((d) => d.key === sk?.key);
    if (def && !kpiSeen.has(def.key)) {
      kpiSeen.add(def.key);
      mergedKpis.push({
        key: def.key,
        label: typeof sk.label === 'string' && sk.label.trim() ? sk.label.trim() : def.label,
        enabled: typeof sk.enabled === 'boolean' ? sk.enabled : def.enabled,
      });
    }
  }
  for (const def of DEFAULT_COCKPIT_KPIS) {
    if (!kpiSeen.has(def.key)) mergedKpis.push({ ...def });
  }

  const topBar: TopBarFeatures = {
    showMarketIndices:
      typeof obj.features?.topBar?.showMarketIndices === 'boolean' ? obj.features.topBar.showMarketIndices : true,
    showAccountScope:
      typeof obj.features?.topBar?.showAccountScope === 'boolean' ? obj.features.topBar.showAccountScope : true,
    showSseBadge: typeof obj.features?.topBar?.showSseBadge === 'boolean' ? obj.features.topBar.showSseBadge : true,
    showQuickTrade:
      typeof obj.features?.topBar?.showQuickTrade === 'boolean' ? obj.features.topBar.showQuickTrade : true,
  };

  const validSpans = new Set<number>([3, 4, 5, 6, 7, 8, 9, 12]);
  const validSizes = new Set<string>(['auto', 'sm', 'md', 'lg', 'xl']);
  const validPresets = new Set<LayoutPresetId>(['balanced', 'chart_focus', 'compact_trader', 'income_dividend']);
  const savedVersion = typeof obj.version === 'number' ? obj.version : 1;
  const savedPreset = obj.activePreset && (obj.activePreset === 'custom' || validPresets.has(obj.activePreset))
    ? obj.activePreset
    : 'balanced';

  // Auto-upgrade non-custom v1 preset layouts to v2 balanced proportions while preserving appearance & features
  let pages: Record<PageKey, WidgetInstance[]>;
  if (savedVersion < LAYOUT_SCHEMA_VERSION && savedPreset !== 'custom') {
    pages = buildPresetPages(savedPreset);
  } else {
    pages = { ...fallback.pages };
    (['cockpit', 'portfolio', 'research', 'ledger', 'radar'] as PageKey[]).forEach((pk) => {
      const arr = obj.pages?.[pk];
      if (Array.isArray(arr)) {
        pages[pk] = arr
          .filter((w) => w && typeof w.id === 'string' && typeof w.type === 'string' && VALID_WIDGET_TYPES.has(w.type as WidgetType))
          .slice(0, MAX_WIDGETS_PER_PAGE)
          .map((w) => {
            const wType = w.type as WidgetType;
            let rawSpan = validSpans.has(w.span) ? w.span : 6;
            let cfg = sanitizeWidgetConfig(wType, w.config);
            if (savedVersion < 6) {
              if (pk === 'radar' && wType === 'radar_spx' && cfg?.itemLimit === 5) {
                cfg = { ...cfg, itemLimit: 4 };
              }
            }
            if (savedVersion === 6 && pk === 'research') {
              if (wType === 'research_chart' && rawSpan === 12) {
                rawSpan = 8;
              }
              if (wType === 'research_orderbook' && rawSpan === 12) {
                rawSpan = 4;
              }
            }
            return {
              id: w.id.slice(0, 64),
              type: wType,
              title: typeof w.title === 'string' ? w.title.slice(0, 80) : undefined,
              subtitle: typeof w.subtitle === 'string' ? w.subtitle.slice(0, 160) : undefined,
              span: clampWidgetSpan(wType, rawSpan),
              size: (validSizes.has(w.size) ? w.size : 'auto') as WidgetSizePreset,
              customHeight:
                typeof w.customHeight === 'number' && Number.isFinite(w.customHeight)
                  ? Math.max(160, Math.min(960, Math.round(w.customHeight)))
                  : null,
              collapsed: Boolean(w.collapsed),
              accent: w.accent && ['none', 'blue', 'emerald', 'amber', 'rose'].includes(w.accent) ? w.accent : 'none',
              config: cfg,
            };
          });
      }
    });
  }

  return {
    version: LAYOUT_SCHEMA_VERSION,
    activePreset: savedPreset,
    appearance: { density, canvasWidth, sidebarWidth, fontScale },
    features: { navItems: orderedNavs, topBar, cockpitKpis: mergedKpis },
    pages,
  };
}

function loadStoredLayout(isDemo = false): WorkspaceLayoutState {
  try {
    const raw = isDemo ? sessionStorage.getItem(DEMO_STORAGE_KEY) : localStorage.getItem(STORAGE_KEY);
    if (!raw) return buildDefaultState();
    return sanitizeState(JSON.parse(raw));
  } catch {
    return buildDefaultState();
  }
}

export interface BootWorkspaceLayout {
  synced: boolean;
  readonly: boolean;
  layout: unknown;
  updated_at?: string;
}

export interface EditingWidgetRef {
  page: PageKey;
  widgetId: string;
}

interface WorkspaceLayoutContextValue {
  layout: WorkspaceLayoutState;
  editMode: boolean;
  setEditMode: (v: boolean) => void;
  toggleEditMode: () => void;

  catalogPage: PageKey | null;
  openCatalog: (page: PageKey) => void;
  closeCatalog: () => void;

  featureManagerOpen: boolean;
  openFeatureManager: () => void;
  closeFeatureManager: () => void;

  editingWidget: EditingWidgetRef | null;
  openWidgetEditor: (page: PageKey, widgetId: string) => void;
  closeWidgetEditor: () => void;

  updateAppearance: (patch: Partial<WorkspaceAppearance>) => void;
  updateTopBar: (patch: Partial<TopBarFeatures>) => void;
  toggleNavItem: (id: PageKey) => void;
  moveNavItem: (id: PageKey, dir: -1 | 1) => void;
  renameNavItem: (id: PageKey, label: string, shortLabel?: string) => void;

  toggleKpiItem: (key: KpiMetricKey) => void;
  moveKpiItem: (key: KpiMetricKey, dir: -1 | 1) => void;
  renameKpiItem: (key: KpiMetricKey, label: string) => void;

  addWidget: (
    page: PageKey,
    type: WidgetType,
    overrides?: Partial<Pick<WidgetInstance, 'title' | 'subtitle' | 'span' | 'size' | 'accent' | 'config'>>
  ) => string;
  removeWidget: (page: PageKey, widgetId: string) => void;
  updateWidget: (page: PageKey, widgetId: string, patch: Partial<WidgetInstance>) => void;
  reorderWidgets: (page: PageKey, sourceId: string, targetId: string) => void;
  moveWidget: (page: PageKey, widgetId: string, dir: -1 | 1) => void;
  duplicateWidget: (page: PageKey, widgetId: string) => void;

  applyPreset: (preset: LayoutPresetId) => void;
  resetPageLayout: (page: PageKey) => void;
  resetAllLayouts: () => void;
  exportConfigJson: () => string;
  importConfigJson: (jsonText: string) => { ok: boolean; error?: string };
  syncSessionMode: (
    mode: SessionInfo['mode'],
    bootLayout?: BootWorkspaceLayout | null,
    options?: { isPlaceholder?: boolean }
  ) => void;
}

export interface WorkspaceEditStateValue {
  editMode: boolean;
  catalogPage: PageKey | null;
  featureManagerOpen: boolean;
  editingWidget: EditingWidgetRef | null;
}

export interface WorkspaceLayoutActionsValue {
  setEditMode: (v: boolean) => void;
  toggleEditMode: () => void;
  openCatalog: (page: PageKey) => void;
  closeCatalog: () => void;
  openFeatureManager: () => void;
  closeFeatureManager: () => void;
  openWidgetEditor: (page: PageKey, widgetId: string) => void;
  closeWidgetEditor: () => void;
  updateAppearance: (patch: Partial<WorkspaceAppearance>) => void;
  updateTopBar: (patch: Partial<TopBarFeatures>) => void;
  toggleNavItem: (id: PageKey) => void;
  moveNavItem: (id: PageKey, dir: -1 | 1) => void;
  renameNavItem: (id: PageKey, label: string, shortLabel?: string) => void;
  toggleKpiItem: (key: KpiMetricKey) => void;
  moveKpiItem: (key: KpiMetricKey, dir: -1 | 1) => void;
  renameKpiItem: (key: KpiMetricKey, label: string) => void;
  addWidget: (
    page: PageKey,
    type: WidgetType,
    overrides?: Partial<Pick<WidgetInstance, 'title' | 'subtitle' | 'span' | 'size' | 'accent' | 'config'>>
  ) => string;
  removeWidget: (page: PageKey, widgetId: string) => void;
  updateWidget: (page: PageKey, widgetId: string, patch: Partial<WidgetInstance>) => void;
  reorderWidgets: (page: PageKey, sourceId: string, targetId: string) => void;
  moveWidget: (page: PageKey, widgetId: string, dir: -1 | 1) => void;
  duplicateWidget: (page: PageKey, widgetId: string) => void;
  applyPreset: (preset: LayoutPresetId) => void;
  resetPageLayout: (page: PageKey) => void;
  resetAllLayouts: () => void;
  exportConfigJson: () => string;
  importConfigJson: (jsonText: string) => { ok: boolean; error?: string };
  syncSessionMode: (
    mode: SessionInfo['mode'],
    bootLayout?: BootWorkspaceLayout | null,
    options?: { isPlaceholder?: boolean }
  ) => void;
}

const WorkspaceLayoutContext = createContext<WorkspaceLayoutContextValue | null>(null);
const WorkspaceEditStateContext = createContext<WorkspaceEditStateValue | null>(null);
const WorkspaceLayoutActionsContext = createContext<WorkspaceLayoutActionsValue | null>(null);

export const WorkspaceLayoutProvider: React.FC<{
  children: React.ReactNode;
  disableCloudSync?: boolean;
}> = ({ children, disableCloudSync }) => {
  const isTestEnv =
    disableCloudSync ??
    (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test';
  const [layout, setLayout] = useState<WorkspaceLayoutState>(() =>
    isTestEnv ? loadStoredLayout(false) : buildDefaultState()
  );
  const [editMode, setEditMode] = useState(false);
  const [catalogPage, setCatalogPage] = useState<PageKey | null>(null);
  const [featureManagerOpen, setFeatureManagerOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<EditingWidgetRef | null>(null);
  const [sessionScope, setSessionScope] = useState<'unknown' | 'owner' | 'demo'>('unknown');
  const [loadedScope, setLoadedScope] = useState<'unknown' | 'owner' | 'demo'>('unknown');
  const [fallbackFetchSeq, setFallbackFetchSeq] = useState(0);
  const [hydrateSeq, setHydrateSeq] = useState(0);

  const sessionScopeRef = useRef<'unknown' | 'owner' | 'demo'>(sessionScope);
  sessionScopeRef.current = sessionScope;
  const loadedScopeRef = useRef<'unknown' | 'owner' | 'demo'>(loadedScope);
  loadedScopeRef.current = loadedScope;
  const cloudWritableRef = useRef(false);
  const hydratedRef = useRef(false);
  const userEditRevRef = useRef(0);
  const syncedRevRef = useRef(0);
  const latestLayoutRef = useRef(layout);
  latestLayoutRef.current = layout;
  const bootLayoutRef = useRef<BootWorkspaceLayout | null>(null);
  const bootIsPlaceholderRef = useRef(false);
  const lastAppliedBootLayoutRef = useRef<BootWorkspaceLayout | null>(null);
  const ownerFreshResolvedRef = useRef(false);
  const ownerFallbackStartedRef = useRef(false);

  const updateUserLayout = useCallback(
    (updater: WorkspaceLayoutState | ((prev: WorkspaceLayoutState) => WorkspaceLayoutState)) => {
      setLayout((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (next === prev) return prev;
        userEditRevRef.current += 1;
        return next;
      });
    },
    []
  );

  // Strictly isolate Demo Mode vs Owner workspace layouts & cloud persistence.
  const syncSessionMode = useCallback(
    (
      mode: SessionInfo['mode'],
      bootLayout?: BootWorkspaceLayout | null,
      options?: { isPlaceholder?: boolean }
    ) => {
      if (isTestEnv) return;
      if (mode === 'demo') {
        bootLayoutRef.current = null;
        bootIsPlaceholderRef.current = false;
        lastAppliedBootLayoutRef.current = null;
        ownerFreshResolvedRef.current = false;
        ownerFallbackStartedRef.current = false;
        cloudWritableRef.current = false;
        hydratedRef.current = true;
        setSessionScope('demo');
        return;
      }
      if (mode === 'owner' || mode === 'local') {
        const isPlaceholder = Boolean(options?.isPlaceholder);
        if (bootLayout !== undefined) {
          bootLayoutRef.current = bootLayout;
        }
        bootIsPlaceholderRef.current = isPlaceholder;

        if (sessionScopeRef.current !== 'owner') {
          ownerFreshResolvedRef.current = false;
          ownerFallbackStartedRef.current = false;
          lastAppliedBootLayoutRef.current = null;
          setSessionScope('owner');
          return;
        }

        // Transition from placeholderData (or stale boot snapshot) to fresh server workspace_layout.
        if (!isPlaceholder) {
          if (bootLayout && (!ownerFreshResolvedRef.current || bootLayout !== lastAppliedBootLayoutRef.current)) {
            const sameRef = bootLayout === lastAppliedBootLayoutRef.current;
            lastAppliedBootLayoutRef.current = bootLayout;
            ownerFreshResolvedRef.current = true;
            cloudWritableRef.current = !bootLayout.readonly;
            hydratedRef.current = true;
            if (userEditRevRef.current === syncedRevRef.current) {
              if (!sameRef && bootLayout.synced && bootLayout.layout && typeof bootLayout.layout === 'object') {
                setLayout(sanitizeState(bootLayout.layout));
                setLoadedScope('owner');
              }
            } else if (cloudWritableRef.current) {
              setHydrateSeq((n) => n + 1);
            }
          } else if (
            bootLayout === null &&
            !ownerFreshResolvedRef.current &&
            !ownerFallbackStartedRef.current
          ) {
            setFallbackFetchSeq((n) => n + 1);
          }
        }
        return;
      }
      // Expired or anonymous: wipe Owner local layout cache so private notes never remain on shared devices
      bootLayoutRef.current = null;
      bootIsPlaceholderRef.current = false;
      lastAppliedBootLayoutRef.current = null;
      ownerFreshResolvedRef.current = false;
      ownerFallbackStartedRef.current = false;
      cloudWritableRef.current = false;
      hydratedRef.current = false;
      userEditRevRef.current = 0;
      syncedRevRef.current = 0;
      clearOwnerWorkspaceCache();
      setSessionScope('unknown');
      setLoadedScope('unknown');
      setLayout(buildDefaultState());
    },
    [isTestEnv]
  );

  useEffect(() => {
    if (isTestEnv || sessionScope === 'unknown') return;
    let active = true;
    if (sessionScope === 'demo') {
      userEditRevRef.current = 0;
      syncedRevRef.current = 0;
      cloudWritableRef.current = false;
      hydratedRef.current = true;
      // Demo mode strictly reads isolated sessionStorage (never leaks Owner localStorage memos/goals)
      setLayout(loadStoredLayout(true));
      setLoadedScope('demo');
      return () => {
        active = false;
      };
    }

    const isScopeEntry = loadedScopeRef.current !== 'owner';
    if (isScopeEntry) {
      userEditRevRef.current = 0;
      syncedRevRef.current = 0;
      hydratedRef.current = false;
      const stored = loadStoredLayout(false);
      const bootRes = bootLayoutRef.current;
      const isPlaceholder = bootIsPlaceholderRef.current;

      // Reuse cloud layout bundled inside /api/v1/bootstrap when available to eliminate an extra RTT.
      if (bootRes) {
        lastAppliedBootLayoutRef.current = bootRes;
        cloudWritableRef.current = !bootRes.readonly;
        if (bootRes.synced && bootRes.layout && typeof bootRes.layout === 'object') {
          setLayout(sanitizeState(bootRes.layout));
        } else {
          setLayout(stored);
        }
        setLoadedScope('owner');
        if (!isPlaceholder) {
          ownerFreshResolvedRef.current = true;
          hydratedRef.current = true;
        }
        return () => {
          active = false;
        };
      }

      setLayout(stored);
      setLoadedScope('owner');
      if (isPlaceholder) {
        // Wait for in-flight bootstrap response before firing fallback getWorkspaceLayout().
        return () => {
          active = false;
        };
      }
    }

    if (ownerFreshResolvedRef.current || ownerFallbackStartedRef.current) {
      return () => {
        active = false;
      };
    }

    ownerFallbackStartedRef.current = true;
    void api
      .getWorkspaceLayout()
      .then((res) => {
        if (!active) return;
        ownerFreshResolvedRef.current = true;
        cloudWritableRef.current = !res.readonly;
        hydratedRef.current = true;
        if (userEditRevRef.current > syncedRevRef.current) {
          if (cloudWritableRef.current) {
            const revAtSend = userEditRevRef.current;
            void api
              .saveWorkspaceLayout(latestLayoutRef.current)
              .then(() => {
                if (syncedRevRef.current < revAtSend) {
                  syncedRevRef.current = revAtSend;
                }
              })
              .catch(() => {});
          }
          return;
        }
        if (res.synced && res.layout && typeof res.layout === 'object') {
          setLayout(sanitizeState(res.layout));
          setLoadedScope('owner');
        }
      })
      .catch(() => {
        if (active) {
          hydratedRef.current = true;
        }
      });

    return () => {
      active = false;
      if (!ownerFreshResolvedRef.current) {
        ownerFallbackStartedRef.current = false;
      }
    };
  }, [sessionScope, fallbackFetchSeq, isTestEnv]);

  // Persist to isolated storage (Demo -> sessionStorage, Owner -> localStorage + SQLite), sync root DOM attributes.
  // Never write to storage before the current sessionScope's initial layout has committed, and never upload to cloud
  // unless an explicit user mutation incremented userEditRevRef beyond syncedRevRef.
  useEffect(() => {
    try {
      if (sessionScope === 'demo' && loadedScope === 'demo') {
        sessionStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(layout));
      } else if ((sessionScope === 'owner' && loadedScope === 'owner') || isTestEnv) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
      }
    } catch {
      // ignore storage quota errors
    }
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-density', layout.appearance.density);
      document.documentElement.setAttribute('data-font-scale', layout.appearance.fontScale);
    }
    if (sessionScope !== 'owner' || loadedScope !== 'owner' || isTestEnv) {
      return;
    }
    if (!hydratedRef.current || !cloudWritableRef.current) {
      return;
    }
    if (userEditRevRef.current <= syncedRevRef.current) {
      return;
    }
    const timer = window.setTimeout(() => {
      const revAtSend = userEditRevRef.current;
      if (revAtSend <= syncedRevRef.current) return;
      void api
        .saveWorkspaceLayout(latestLayoutRef.current)
        .then(() => {
          if (syncedRevRef.current < revAtSend) {
            syncedRevRef.current = revAtSend;
          }
        })
        .catch(() => {});
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [layout, sessionScope, loadedScope, hydrateSeq, isTestEnv]);

  const toggleEditMode = useCallback(() => setEditMode((v) => !v), []);
  const openCatalog = useCallback((page: PageKey) => setCatalogPage(page), []);
  const closeCatalog = useCallback(() => setCatalogPage(null), []);
  const openFeatureManager = useCallback(() => setFeatureManagerOpen(true), []);
  const closeFeatureManager = useCallback(() => setFeatureManagerOpen(false), []);
  const openWidgetEditor = useCallback((page: PageKey, widgetId: string) => {
    setEditingWidget({ page, widgetId });
  }, []);
  const closeWidgetEditor = useCallback(() => setEditingWidget(null), []);

  const updateAppearance = useCallback(
    (patch: Partial<WorkspaceAppearance>) => {
      updateUserLayout((prev) => ({
        ...prev,
        appearance: {
          ...prev.appearance,
          ...patch,
          sidebarWidth:
            patch.sidebarWidth !== undefined
              ? Math.max(200, Math.min(300, Math.round(patch.sidebarWidth)))
              : prev.appearance.sidebarWidth,
        },
      }));
    },
    [updateUserLayout]
  );

  const updateTopBar = useCallback(
    (patch: Partial<TopBarFeatures>) => {
      updateUserLayout((prev) => ({
        ...prev,
        features: {
          ...prev.features,
          topBar: { ...prev.features.topBar, ...patch },
        },
      }));
    },
    [updateUserLayout]
  );

  const toggleNavItem = useCallback(
    (id: PageKey) => {
      updateUserLayout((prev) => {
        const enabledCount = prev.features.navItems.filter((n) => n.enabled).length;
        const target = prev.features.navItems.find((n) => n.id === id);
        if (target?.enabled && enabledCount <= 1) return prev; // Keep at least 1 active nav item
        return {
          ...prev,
          features: {
            ...prev.features,
            navItems: prev.features.navItems.map((n) => (n.id === id ? { ...n, enabled: !n.enabled } : n)),
          },
        };
      });
    },
    [updateUserLayout]
  );

  const moveNavItem = useCallback(
    (id: PageKey, dir: -1 | 1) => {
      updateUserLayout((prev) => {
        const list = [...prev.features.navItems];
        const idx = list.findIndex((n) => n.id === id);
        const nextIdx = idx + dir;
        if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return prev;
        [list[idx], list[nextIdx]] = [list[nextIdx], list[idx]];
        return {
          ...prev,
          features: { ...prev.features, navItems: list },
        };
      });
    },
    [updateUserLayout]
  );

  const renameNavItem = useCallback(
    (id: PageKey, label: string, shortLabel?: string) => {
      const clean = label.trim();
      if (!clean) return;
      updateUserLayout((prev) => ({
        ...prev,
        features: {
          ...prev.features,
          navItems: prev.features.navItems.map((n) =>
            n.id === id ? { ...n, label: clean, shortLabel: (shortLabel ?? clean.slice(0, 3)).trim() || n.shortLabel } : n
          ),
        },
      }));
    },
    [updateUserLayout]
  );

  const toggleKpiItem = useCallback(
    (key: KpiMetricKey) => {
      updateUserLayout((prev) => {
        const enabledCount = prev.features.cockpitKpis.filter((k) => k.enabled).length;
        const target = prev.features.cockpitKpis.find((k) => k.key === key);
        if (target?.enabled && enabledCount <= 1) return prev;
        return {
          ...prev,
          features: {
            ...prev.features,
            cockpitKpis: prev.features.cockpitKpis.map((k) => (k.key === key ? { ...k, enabled: !k.enabled } : k)),
          },
        };
      });
    },
    [updateUserLayout]
  );

  const moveKpiItem = useCallback(
    (key: KpiMetricKey, dir: -1 | 1) => {
      updateUserLayout((prev) => {
        const list = [...prev.features.cockpitKpis];
        const idx = list.findIndex((k) => k.key === key);
        const nextIdx = idx + dir;
        if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return prev;
        [list[idx], list[nextIdx]] = [list[nextIdx], list[idx]];
        return {
          ...prev,
          features: { ...prev.features, cockpitKpis: list },
        };
      });
    },
    [updateUserLayout]
  );

  const renameKpiItem = useCallback(
    (key: KpiMetricKey, label: string) => {
      const clean = label.trim();
      if (!clean) return;
      updateUserLayout((prev) => ({
        ...prev,
        features: {
          ...prev.features,
          cockpitKpis: prev.features.cockpitKpis.map((k) => (k.key === key ? { ...k, label: clean } : k)),
        },
      }));
    },
    [updateUserLayout]
  );

  const addWidget = useCallback(
    (
      page: PageKey,
      type: WidgetType,
      overrides?: Partial<Pick<WidgetInstance, 'title' | 'subtitle' | 'span' | 'size' | 'accent' | 'config'>>
    ): string => {
      if ((latestLayoutRef.current.pages[page]?.length ?? 0) >= MAX_WIDGETS_PER_PAGE) {
        return '';
      }
      const id = `${page}-${type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const instance: WidgetInstance = {
        id,
        type,
        title: overrides?.title,
        subtitle: overrides?.subtitle,
        span: clampWidgetSpan(type, overrides?.span ?? 6),
        size: overrides?.size ?? 'auto',
        accent: overrides?.accent ?? 'none',
        customHeight: null,
        collapsed: false,
        config: overrides?.config ? JSON.parse(JSON.stringify(overrides.config)) : {},
      };
      updateUserLayout((prev) => {
        if (prev.pages[page].length >= MAX_WIDGETS_PER_PAGE) return prev;
        return {
          ...prev,
          activePreset: 'custom',
          pages: {
            ...prev.pages,
            [page]: [...prev.pages[page], instance],
          },
        };
      });
      return id;
    },
    [updateUserLayout]
  );

  const removeWidget = useCallback(
    (page: PageKey, widgetId: string) => {
      updateUserLayout((prev) => ({
        ...prev,
        activePreset: 'custom',
        pages: {
          ...prev.pages,
          [page]: prev.pages[page].filter((w) => w.id !== widgetId),
        },
      }));
      setEditingWidget((cur) => (cur && cur.page === page && cur.widgetId === widgetId ? null : cur));
    },
    [updateUserLayout]
  );

  const updateWidget = useCallback(
    (page: PageKey, widgetId: string, patch: Partial<WidgetInstance>) => {
      updateUserLayout((prev) => ({
        ...prev,
        activePreset: 'custom',
        pages: {
          ...prev.pages,
          [page]: prev.pages[page].map((w) => {
            if (w.id !== widgetId) return w;
            const mergedConfig =
              patch.config !== undefined ? sanitizeWidgetConfig(w.type as WidgetType, { ...(w.config ?? {}), ...patch.config }) : w.config;
            const nextSpan = patch.span !== undefined ? clampWidgetSpan(w.type, patch.span) : clampWidgetSpan(w.type, w.span);
            return {
              ...w,
              ...patch,
              span: nextSpan,
              config: mergedConfig,
            };
          }),
        },
      }));
    },
    [updateUserLayout]
  );

  const reorderWidgets = useCallback(
    (page: PageKey, sourceId: string, targetId: string) => {
      if (sourceId === targetId) return;
      updateUserLayout((prev) => {
        const list = [...prev.pages[page]];
        const fromIdx = list.findIndex((w) => w.id === sourceId);
        const toIdx = list.findIndex((w) => w.id === targetId);
        if (fromIdx < 0 || toIdx < 0) return prev;
        const [moved] = list.splice(fromIdx, 1);
        list.splice(toIdx, 0, moved);
        return {
          ...prev,
          activePreset: 'custom',
          pages: { ...prev.pages, [page]: list },
        };
      });
    },
    [updateUserLayout]
  );

  const moveWidget = useCallback(
    (page: PageKey, widgetId: string, dir: -1 | 1) => {
      updateUserLayout((prev) => {
        const list = [...prev.pages[page]];
        const idx = list.findIndex((w) => w.id === widgetId);
        const nextIdx = idx + dir;
        if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return prev;
        [list[idx], list[nextIdx]] = [list[nextIdx], list[idx]];
        return {
          ...prev,
          activePreset: 'custom',
          pages: { ...prev.pages, [page]: list },
        };
      });
    },
    [updateUserLayout]
  );

  const duplicateWidget = useCallback(
    (page: PageKey, widgetId: string) => {
      updateUserLayout((prev) => {
        if (prev.pages[page].length >= MAX_WIDGETS_PER_PAGE) return prev;
        const list = [...prev.pages[page]];
        const idx = list.findIndex((w) => w.id === widgetId);
        if (idx < 0) return prev;
        const src = list[idx];
        const clone: WidgetInstance = {
          ...src,
          id: `${page}-${src.type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          title: src.title ? `${src.title} (副本)` : undefined,
          config: src.config ? JSON.parse(JSON.stringify(src.config)) : undefined,
        };
        list.splice(idx + 1, 0, clone);
        return {
          ...prev,
          activePreset: 'custom',
          pages: { ...prev.pages, [page]: list },
        };
      });
    },
    [updateUserLayout]
  );

  const applyPreset = useCallback(
    (preset: LayoutPresetId) => {
      const meta = LAYOUT_PRESETS.find((p) => p.id === preset);
      updateUserLayout((prev) => ({
        ...prev,
        activePreset: preset,
        appearance: {
          ...prev.appearance,
          density: meta?.density ?? prev.appearance.density,
        },
        pages: buildPresetPages(preset),
      }));
    },
    [updateUserLayout]
  );

  const resetPageLayout = useCallback(
    (page: PageKey) => {
      const defPages = buildPresetPages('balanced');
      updateUserLayout((prev) => ({
        ...prev,
        pages: {
          ...prev.pages,
          [page]: defPages[page],
        },
      }));
    },
    [updateUserLayout]
  );

  const resetAllLayouts = useCallback(() => {
    updateUserLayout(buildDefaultState());
  }, [updateUserLayout]);

  const exportConfigJson = useCallback(() => JSON.stringify(latestLayoutRef.current, null, 2), []);

  const importConfigJson = useCallback(
    (jsonText: string): { ok: boolean; error?: string } => {
      try {
        if (typeof jsonText !== 'string' || jsonText.length > MAX_IMPORT_JSON_BYTES) {
          return { ok: false, error: '配置 JSON 超过 128 KB 安全大小限制' };
        }
        const parsed = JSON.parse(jsonText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, error: '配置 JSON 格式无效' };
        }
        updateUserLayout(sanitizeState(parsed));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'JSON 解析失败' };
      }
    },
    [updateUserLayout]
  );

  const value = useMemo<WorkspaceLayoutContextValue>(
    () => ({
      layout,
      editMode,
      setEditMode,
      toggleEditMode,
      catalogPage,
      openCatalog,
      closeCatalog,
      featureManagerOpen,
      openFeatureManager,
      closeFeatureManager,
      editingWidget,
      openWidgetEditor,
      closeWidgetEditor,
      updateAppearance,
      updateTopBar,
      toggleNavItem,
      moveNavItem,
      renameNavItem,
      toggleKpiItem,
      moveKpiItem,
      renameKpiItem,
      addWidget,
      removeWidget,
      updateWidget,
      reorderWidgets,
      moveWidget,
      duplicateWidget,
      applyPreset,
      resetPageLayout,
      resetAllLayouts,
      exportConfigJson,
      importConfigJson,
      syncSessionMode,
    }),
    [
      layout,
      editMode,
      toggleEditMode,
      catalogPage,
      openCatalog,
      closeCatalog,
      featureManagerOpen,
      openFeatureManager,
      closeFeatureManager,
      editingWidget,
      openWidgetEditor,
      closeWidgetEditor,
      updateAppearance,
      updateTopBar,
      toggleNavItem,
      moveNavItem,
      renameNavItem,
      toggleKpiItem,
      moveKpiItem,
      renameKpiItem,
      addWidget,
      removeWidget,
      updateWidget,
      reorderWidgets,
      moveWidget,
      duplicateWidget,
      applyPreset,
      resetPageLayout,
      resetAllLayouts,
      exportConfigJson,
      importConfigJson,
      syncSessionMode,
    ]
  );

  const editStateValue = useMemo<WorkspaceEditStateValue>(
    () => ({ editMode, catalogPage, featureManagerOpen, editingWidget }),
    [editMode, catalogPage, featureManagerOpen, editingWidget]
  );

  const actionsValue = useMemo<WorkspaceLayoutActionsValue>(
    () => ({
      setEditMode,
      toggleEditMode,
      openCatalog,
      closeCatalog,
      openFeatureManager,
      closeFeatureManager,
      openWidgetEditor,
      closeWidgetEditor,
      updateAppearance,
      updateTopBar,
      toggleNavItem,
      moveNavItem,
      renameNavItem,
      toggleKpiItem,
      moveKpiItem,
      renameKpiItem,
      addWidget,
      removeWidget,
      updateWidget,
      reorderWidgets,
      moveWidget,
      duplicateWidget,
      applyPreset,
      resetPageLayout,
      resetAllLayouts,
      exportConfigJson,
      importConfigJson,
      syncSessionMode,
    }),
    [
      toggleEditMode,
      openCatalog,
      closeCatalog,
      openFeatureManager,
      closeFeatureManager,
      openWidgetEditor,
      closeWidgetEditor,
      updateAppearance,
      updateTopBar,
      toggleNavItem,
      moveNavItem,
      renameNavItem,
      toggleKpiItem,
      moveKpiItem,
      renameKpiItem,
      addWidget,
      removeWidget,
      updateWidget,
      reorderWidgets,
      moveWidget,
      duplicateWidget,
      applyPreset,
      resetPageLayout,
      resetAllLayouts,
      exportConfigJson,
      importConfigJson,
      syncSessionMode,
    ]
  );

  return (
    <WorkspaceLayoutActionsContext.Provider value={actionsValue}>
      <WorkspaceEditStateContext.Provider value={editStateValue}>
        <WorkspaceLayoutContext.Provider value={value}>{children}</WorkspaceLayoutContext.Provider>
      </WorkspaceEditStateContext.Provider>
    </WorkspaceLayoutActionsContext.Provider>
  );
};

export function useWorkspaceLayout() {
  const ctx = useContext(WorkspaceLayoutContext);
  if (!ctx) throw new Error('useWorkspaceLayout must be used within WorkspaceLayoutProvider');
  return ctx;
}

export function useWorkspaceEditState() {
  const ctx = useContext(WorkspaceEditStateContext);
  if (!ctx) throw new Error('useWorkspaceEditState must be used within WorkspaceLayoutProvider');
  return ctx;
}

export function useWorkspaceLayoutActions() {
  const ctx = useContext(WorkspaceLayoutActionsContext);
  if (!ctx) throw new Error('useWorkspaceLayoutActions must be used within WorkspaceLayoutProvider');
  return ctx;
}
