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

export interface WidgetCatalogMeta {
  type: WidgetType;
  name: string;
  description: string;
  category: 'cockpit' | 'portfolio' | 'research' | 'ledger' | 'radar' | 'custom';
  pages: PageKey[];
  defaultSpan: WidgetSpan;
  defaultSize: WidgetSizePreset;
  allowMultiple?: boolean;
  defaultConfig?: Record<string, unknown>;
}

export const WIDGET_CATALOG: WidgetCatalogMeta[] = [
  // Cockpit & Shared
  {
    type: 'kpi_ribbon',
    name: '核心资产 KPI 指标栏',
    description: '总净资产、当日盈亏、浮盈、已实现、现金购买力、Beta/股息等可增删指标条',
    category: 'cockpit',
    pages: ['cockpit'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },
  {
    type: 'equity_curve',
    name: '含现金总资产曲线与归因',
    description: '总资产 (NAV) 历史走势、持仓/现金分层与 SPY/QQQ 基准对比',
    category: 'cockpit',
    pages: ['cockpit'],
    defaultSpan: 12,
    defaultSize: 'md',
    defaultConfig: { compactHero: true, showSubChart: true, showAttribution: true },
  },
  {
    type: 'margin_health',
    name: '多券商账户与保证金健康',
    description: 'Schwab / IBKR 分账户净值、购买力与 Margin 缓冲率监控',
    category: 'cockpit',
    pages: ['cockpit'],
    defaultSpan: 4,
    defaultSize: 'auto',
  },
  {
    type: 'heatmap',
    name: '持仓市值热力图',
    description: '面积代表持仓权重，色彩实时反映今日涨跌幅，支持高度拉伸',
    category: 'cockpit',
    pages: ['cockpit', 'portfolio'],
    defaultSpan: 6,
    defaultSize: 'md',
  },
  {
    type: 'movers',
    name: '今日领涨 / 领跌持仓',
    description: '快速洞察组合内涨幅前列与回调前列标的',
    category: 'cockpit',
    pages: ['cockpit', 'radar'],
    defaultSpan: 6,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 5 },
  },
  {
    type: 'allocation_donut',
    name: '资产与账户分布环形图',
    description: '按标的、资产类型或分账户可视化资产占比',
    category: 'cockpit',
    pages: ['cockpit', 'portfolio'],
    defaultSpan: 4,
    defaultSize: 'auto',
  },
  {
    type: 'catalysts',
    name: '近期财报与除息催化',
    description: '未来 14 天持仓财报发布与除息事件提醒',
    category: 'cockpit',
    pages: ['cockpit'],
    defaultSpan: 4,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 6 },
  },
  {
    type: 'recent_orders',
    name: '最近委托与交易通道',
    description: '最近 14 天活动与历史委托状态一览，支持快捷新建委托',
    category: 'cockpit',
    pages: ['cockpit'],
    defaultSpan: 4,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 4 },
  },
  {
    type: 'dividend_bars',
    name: '近 12 个月派息现金流柱图',
    description: '按当前持股回溯过去 12 个月分红现金流及月均参考线',
    category: 'cockpit',
    pages: ['cockpit', 'portfolio', 'ledger'],
    defaultSpan: 6,
    defaultSize: 'md',
  },
  {
    type: 'top_holdings',
    name: '核心重仓速览表',
    description: '紧凑展示权重最高的持仓标的、现价、今日涨跌与浮盈',
    category: 'cockpit',
    pages: ['cockpit'],
    defaultSpan: 6,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 8 },
  },

  // Portfolio
  {
    type: 'portfolio_holdings',
    name: '多券商聚合持仓矩阵',
    description: '支持 Schwab 整股 + IBKR 碎股合分账、模糊搜索、动量与估值切换',
    category: 'portfolio',
    pages: ['portfolio'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },
  {
    type: 'portfolio_allocation',
    name: '资产与账户分布占比',
    description: '组合标的、资产大类与券商分账户环形图',
    category: 'portfolio',
    pages: ['portfolio'],
    defaultSpan: 4,
    defaultSize: 'auto',
  },
  {
    type: 'portfolio_sectors',
    name: 'GICS 行业穿透暴露',
    description: '合并直接持仓与 ETF 底层穿透后的 GICS 行业权重',
    category: 'portfolio',
    pages: ['portfolio'],
    defaultSpan: 4,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 10 },
  },
  {
    type: 'portfolio_xray_stocks',
    name: '底层股票真实暴露 (X-Ray)',
    description: '识别直接持股与 ETF 穿透后的双重重叠风险敞口',
    category: 'portfolio',
    pages: ['portfolio'],
    defaultSpan: 12,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 20 },
  },
  {
    type: 'portfolio_orders',
    name: '活动与历史委托工作台',
    description: '查看多券商委托明细，支持一键改单与撤单',
    category: 'portfolio',
    pages: ['portfolio'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },

  // Research
  {
    type: 'research_chart',
    name: '行情抬头与交互 K 线图',
    description: '实时报价、盘前盘后、52W 区间、K 线均线与 B/S 成交标注',
    category: 'research',
    pages: ['research'],
    defaultSpan: 8,
    defaultSize: 'lg',
  },
  {
    type: 'research_orderbook',
    name: '实时十档盘口 / NBBO 深度',
    description: '买卖盘力道对比、价差 Spread，点击档位自动带入限价单',
    category: 'research',
    pages: ['research'],
    defaultSpan: 4,
    defaultSize: 'auto',
  },
  {
    type: 'research_analysis',
    name: '多维深度投研面板',
    description: '估值与目标价 / 财报与预期 / 主力与筹码 / 技术信号 / 批次新闻',
    category: 'research',
    pages: ['research'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },
  {
    type: 'research_position',
    name: '我的持仓与 HIFO 成本卡',
    description: '当前标的持有股数、市值、综合成本与 HIFO 首抵批次',
    category: 'research',
    pages: ['research'],
    defaultSpan: 5,
    defaultSize: 'auto',
  },
  {
    type: 'research_profile',
    name: '公司与证券基本档案',
    description: '所属行业、市值、CEO、员工规模、上市时间与官网入口',
    category: 'research',
    pages: ['research'],
    defaultSpan: 7,
    defaultSize: 'auto',
  },

  // Radar
  {
    type: 'radar_news',
    name: '持仓要闻与主力动向流',
    description: '聚合美国宏观焦点、Form 4 高管内幕交易与持仓快讯',
    category: 'radar',
    pages: ['radar'],
    defaultSpan: 7,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 6 },
  },
  {
    type: 'radar_movers',
    name: '四盘别实时异动',
    description: '盘前 / 盘中 / 盘后 / 夜盘分时段异动监控',
    category: 'radar',
    pages: ['radar'],
    defaultSpan: 6,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 8 },
  },
  {
    type: 'radar_spx',
    name: 'S&P 500 领涨 / 领跌广度',
    description: '标普 500 成分股当日最强与最弱广度扫描',
    category: 'radar',
    pages: ['radar'],
    defaultSpan: 6,
    defaultSize: 'auto',
    defaultConfig: { itemLimit: 5 },
  },
  {
    type: 'radar_watchlist',
    name: '美股与 ETF 专精自选池',
    description: '多周期动量 (5D/20D/YTD)、PE、市值与融券标签',
    category: 'radar',
    pages: ['radar'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },
  {
    type: 'radar_calendar',
    name: '财报、除息与宏观日历',
    description: '14/30/60 天美联储宏观事件与持仓公司日历',
    category: 'radar',
    pages: ['radar'],
    defaultSpan: 5,
    defaultSize: 'auto',
  },

  // Ledger
  {
    type: 'ledger_kpis',
    name: '账本核心绩效指标栏',
    description: '已实现总盈亏、短/长期资本利得、胜率、手续费与融资利息',
    category: 'ledger',
    pages: ['ledger'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },
  {
    type: 'ledger_realized',
    name: '已实现交易配对明细',
    description: '支持 HIFO / FIFO / AVG 算法展开单笔抵扣税批',
    category: 'ledger',
    pages: ['ledger'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },
  {
    type: 'ledger_open_lots',
    name: '未平仓库存税务批次',
    description: '按当前税务算法排序下一笔卖出将最先扣减的批次',
    category: 'ledger',
    pages: ['ledger'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },
  {
    type: 'ledger_transactions',
    name: '全券商资金与成交流水',
    description: 'Schwab + IBKR 买卖成交、派息、入金与利息全量明细',
    category: 'ledger',
    pages: ['ledger'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },
  {
    type: 'ledger_dividends',
    name: '股息入账与未来 45 天预计派息',
    description: '已真实入账股息流水与未来 45 天预计除息现金流',
    category: 'ledger',
    pages: ['ledger'],
    defaultSpan: 12,
    defaultSize: 'auto',
  },

  // Universal Custom Widgets (can be added to ANY page, multiple instances allowed!)
  {
    type: 'custom_watchlist',
    name: '自定义标的监控板',
    description: '自由增删关注的美股/ETF 代码，一键速览、进入投研或下单',
    category: 'custom',
    pages: ['cockpit', 'portfolio', 'research', 'ledger', 'radar'],
    defaultSpan: 4,
    defaultSize: 'auto',
    allowMultiple: true,
    defaultConfig: { symbols: ['NVDA', 'AAPL', 'MSFT', 'VOO', 'QQQ'] },
  },
  {
    type: 'custom_checklist',
    name: '交易纪律 / 每日检查清单',
    description: '可交互勾选、增删修改盘前/盘后检查项，沉淀交易纪律',
    category: 'custom',
    pages: ['cockpit', 'portfolio', 'research', 'ledger', 'radar'],
    defaultSpan: 4,
    defaultSize: 'auto',
    allowMultiple: true,
    defaultConfig: {
      items: [
        { id: 'c1', text: '检查大盘指数与 VIX 波动率异动', done: false },
        { id: 'c2', text: '确认单只标的仓位未超过风控上限', done: false },
        { id: 'c3', text: '卖出前核对 HIFO 首抵税批与税期', done: false },
      ],
    },
  },
  {
    type: 'custom_memo',
    name: '投研备忘录 / 策略笔记',
    description: '随时记录和修改交易计划、目标价位、宏观观察与复盘心得',
    category: 'custom',
    pages: ['cockpit', 'portfolio', 'research', 'ledger', 'radar'],
    defaultSpan: 4,
    defaultSize: 'auto',
    allowMultiple: true,
    defaultConfig: {
      content: '• 关注核心持仓财报窗口与指引变化\n• 回调至均线支撑位分批建仓，保留 >= 10% 现金安全垫',
    },
  },
  {
    type: 'custom_goal',
    name: '资产 / 股息目标进度器',
    description: '设定总净资产、年化股息或现金储备目标，实时追踪完成率',
    category: 'custom',
    pages: ['cockpit', 'portfolio', 'research', 'ledger', 'radar'],
    defaultSpan: 4,
    defaultSize: 'auto',
    allowMultiple: true,
    defaultConfig: { metric: 'total_assets', target: 250000, note: '年度净资产里程碑' },
  },
  {
    type: 'custom_shortcuts',
    name: '自定义快捷功能入口',
    description: '自定义常用页面、个股投研、外部投研站点或系统动作按钮',
    category: 'custom',
    pages: ['cockpit', 'portfolio', 'research', 'ledger', 'radar'],
    defaultSpan: 4,
    defaultSize: 'auto',
    allowMultiple: true,
    defaultConfig: {
      links: [
        { id: 'l1', label: 'NVDA 深度投研', target: '/research/NVDA', kind: 'route' },
        { id: 'l2', label: 'ETF X-Ray 穿透', target: '/portfolio?tab=xray', kind: 'route' },
        { id: 'l3', label: '全量同步数据', target: 'action:sync', kind: 'action' },
        { id: 'l4', label: 'SEC EDGAR', target: 'https://www.sec.gov/edgar/searchedgar/companysearch', kind: 'external' },
      ],
    },
  },
];

export function getCatalogMeta(type: WidgetType): WidgetCatalogMeta | undefined {
  return WIDGET_CATALOG.find((c) => c.type === type);
}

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
  sidebarWidth: 208,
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
  // Portfolio: 12 | 4+4+4 | 12 | 12 — zero crushed tables or orphan gaps
  const basePortfolio: WidgetInstance[] = [
    { id: 'pf-holdings', type: 'portfolio_holdings', span: 12, size: 'auto' },
    { id: 'pf-alloc', type: 'portfolio_allocation', span: 4, size: 'auto' },
    { id: 'pf-sectors', type: 'portfolio_sectors', span: 4, size: 'auto', config: { itemLimit: 10 } },
    { id: 'pf-div', type: 'dividend_bars', span: 4, size: 'md' },
    { id: 'pf-xray', type: 'portfolio_xray_stocks', span: 12, size: 'auto', config: { itemLimit: 20 } },
    { id: 'pf-orders', type: 'portfolio_orders', span: 12, size: 'auto' },
  ];

  // Research: 8+4 (or 9+3) | 5+7 | 12 — eliminates orphaned 4-col profile card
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

  // Radar: 6+6 | 12 | 7+5 — gives 8-column watchlist table full breathing room
  const baseRadar: WidgetInstance[] = [
    { id: 'rad-movers', type: 'radar_movers', span: 6, size: 'auto', config: { itemLimit: 8 } },
    { id: 'rad-spx', type: 'radar_spx', span: 6, size: 'auto', config: { itemLimit: 5 } },
    { id: 'rad-watch', type: 'radar_watchlist', span: 12, size: 'auto' },
    { id: 'rad-news', type: 'radar_news', span: 7, size: 'auto', config: { itemLimit: 6 } },
    { id: 'rad-cal', type: 'radar_calendar', span: 5, size: 'auto' },
  ];

  // Ledger: full-width stacked tables prevent column clipping at 1280px desktop viewports
  const baseLedger: WidgetInstance[] = [
    { id: 'led-kpis', type: 'ledger_kpis', span: 12, size: 'auto' },
    { id: 'led-realized', type: 'ledger_realized', span: 12, size: 'auto' },
    { id: 'led-lots', type: 'ledger_open_lots', span: 12, size: 'auto' },
    { id: 'led-div', type: 'ledger_dividends', span: 12, size: 'auto' },
    { id: 'led-divbars', type: 'dividend_bars', span: 12, size: 'sm' },
    { id: 'led-tx', type: 'ledger_transactions', span: 12, size: 'auto' },
  ];

  if (preset === 'chart_focus') {
    return {
      cockpit: [
        { id: 'ck-kpi', type: 'kpi_ribbon', span: 12, size: 'auto' },
        {
          id: 'ck-curve',
          type: 'equity_curve',
          span: 12,
          size: 'xl',
          config: { compactHero: false, showSubChart: true, showAttribution: true },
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
        { id: 'ck-kpi', type: 'kpi_ribbon', span: 12, size: 'auto' },
        { id: 'ck-heatmap', type: 'heatmap', span: 6, size: 'md' },
        { id: 'ck-movers', type: 'movers', span: 6, size: 'auto', config: { itemLimit: 6 } },
        {
          id: 'ck-curve',
          type: 'equity_curve',
          span: 8,
          size: 'md',
          config: { compactHero: true, showSubChart: false, showAttribution: false },
        },
        { id: 'ck-margin', type: 'margin_health', span: 4, size: 'auto' },
        { id: 'ck-top', type: 'top_holdings', span: 7, size: 'auto', config: { itemLimit: 8 } },
        { id: 'ck-orders', type: 'recent_orders', span: 5, size: 'auto', config: { itemLimit: 6 } },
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
        { id: 'ck-kpi', type: 'kpi_ribbon', span: 12, size: 'auto' },
        { id: 'ck-div', type: 'dividend_bars', span: 7, size: 'lg' },
        { id: 'ck-alloc', type: 'allocation_donut', span: 5, size: 'auto' },
        { id: 'ck-top', type: 'top_holdings', span: 8, size: 'auto', config: { itemLimit: 8 } },
        { id: 'ck-cat', type: 'catalysts', span: 4, size: 'auto', config: { itemLimit: 8 } },
        {
          id: 'ck-curve',
          type: 'equity_curve',
          span: 8,
          size: 'md',
          config: { compactHero: true, showSubChart: false, showAttribution: false },
        },
        { id: 'ck-margin', type: 'margin_health', span: 4, size: 'auto' },
      ],
      portfolio: basePortfolio,
      research: baseResearch,
      radar: baseRadar,
      ledger: baseLedger,
    };
  }

  // Default: 'balanced' — 12 | 12 (streamlined compact hero) | 7+5 | 4+4+4 | 7+5
  return {
    cockpit: [
      { id: 'ck-kpi', type: 'kpi_ribbon', span: 12, size: 'auto' },
      {
        id: 'ck-curve',
        type: 'equity_curve',
        span: 12,
        size: 'md',
        config: { compactHero: true, showSubChart: true, showAttribution: true },
      },
      { id: 'ck-heatmap', type: 'heatmap', span: 7, size: 'md' },
      { id: 'ck-movers', type: 'movers', span: 5, size: 'auto', config: { itemLimit: 6 } },
      { id: 'ck-margin', type: 'margin_health', span: 4, size: 'auto' },
      { id: 'ck-alloc', type: 'allocation_donut', span: 4, size: 'auto' },
      { id: 'ck-cat', type: 'catalysts', span: 4, size: 'auto', config: { itemLimit: 6 } },
      { id: 'ck-top', type: 'top_holdings', span: 7, size: 'auto', config: { itemLimit: 8 } },
      { id: 'ck-orders', type: 'recent_orders', span: 5, size: 'auto', config: { itemLimit: 5 } },
    ],
    portfolio: basePortfolio,
    research: baseResearch,
    radar: baseRadar,
    ledger: baseLedger,
  };
}

export const LAYOUT_PRESETS: Array<{ id: LayoutPresetId; label: string; desc: string; density: DensityMode }> = [
  { id: 'balanced', label: '均衡全景', desc: '全宽紧凑净值曲线 + 热力图异动 + 三栏洞察与重仓委托', density: 'comfortable' },
  { id: 'chart_focus', label: '大图沉浸', desc: '12 列全展净值曲线 + 放大版热力图与 9/3 宽幅 K 线', density: 'comfortable' },
  { id: 'compact_trader', label: '高密盯盘', desc: '紧凑间距，前置热力图、实时异动、重仓与快捷委托', density: 'compact' },
  { id: 'income_dividend', label: '股息现金流', desc: '突出 12 个月派息柱图、资产占比与除息催化日历', density: 'comfortable' },
];

const LAYOUT_SCHEMA_VERSION = 2;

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
        let safeTarget = '';
        if (kind === 'external') {
          safeTarget = safeExternalUrl(rawTarget) ?? '';
        } else if (kind === 'action') {
          safeTarget = ALLOWED_SHORTCUT_ACTIONS.has(rawTarget) ? rawTarget : '';
        } else {
          safeTarget = safeInternalRoute(rawTarget, '');
        }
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
      ? Math.max(180, Math.min(280, Math.round(obj.appearance.sidebarWidth)))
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
          .filter((w) => w && typeof w.id === 'string' && typeof w.type === 'string' && Boolean(getCatalogMeta(w.type as WidgetType)))
          .slice(0, 30)
          .map((w) => ({
            id: w.id.slice(0, 64),
            type: w.type as WidgetType,
            title: typeof w.title === 'string' ? w.title.slice(0, 80) : undefined,
            subtitle: typeof w.subtitle === 'string' ? w.subtitle.slice(0, 160) : undefined,
            span: (validSpans.has(w.span) ? w.span : 6) as WidgetSpan,
            size: (validSizes.has(w.size) ? w.size : 'auto') as WidgetSizePreset,
            customHeight:
              typeof w.customHeight === 'number' && Number.isFinite(w.customHeight)
                ? Math.max(160, Math.min(960, Math.round(w.customHeight)))
                : null,
            collapsed: Boolean(w.collapsed),
            accent: w.accent && ['none', 'blue', 'emerald', 'amber', 'rose'].includes(w.accent) ? w.accent : 'none',
            config: sanitizeWidgetConfig(w.type as WidgetType, w.config),
          }));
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
    bootLayout?: { synced: boolean; readonly: boolean; layout: unknown } | null
  ) => void;
}

const WorkspaceLayoutContext = createContext<WorkspaceLayoutContextValue | null>(null);

export const WorkspaceLayoutProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const isTestEnv = (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test';
  const [layout, setLayout] = useState<WorkspaceLayoutState>(() =>
    isTestEnv ? loadStoredLayout(false) : buildDefaultState()
  );
  const [editMode, setEditMode] = useState(false);
  const [catalogPage, setCatalogPage] = useState<PageKey | null>(null);
  const [featureManagerOpen, setFeatureManagerOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<EditingWidgetRef | null>(null);
  const [sessionScope, setSessionScope] = useState<'unknown' | 'owner' | 'demo'>('unknown');
  const cloudWritableRef = useRef(false);
  const hydratedRef = useRef(false);
  const skipNextUploadRef = useRef(false);
  const bootLayoutRef = useRef<{ synced: boolean; readonly: boolean; layout: unknown } | null>(null);

  // Strictly isolate Demo Mode vs Owner workspace layouts & cloud persistence.
  const syncSessionMode = useCallback(
    (mode: SessionInfo['mode'], bootLayout?: { synced: boolean; readonly: boolean; layout: unknown } | null) => {
      if (isTestEnv) return;
      if (mode === 'demo') {
        bootLayoutRef.current = null;
        cloudWritableRef.current = false;
        hydratedRef.current = true;
        setSessionScope('demo');
        return;
      }
      if (mode === 'owner' || mode === 'local') {
        if (bootLayout !== undefined) {
          bootLayoutRef.current = bootLayout;
        }
        setSessionScope('owner');
        return;
      }
      // Expired or anonymous: wipe Owner local layout cache so private notes never remain on shared devices
      bootLayoutRef.current = null;
      cloudWritableRef.current = false;
      hydratedRef.current = false;
      clearOwnerWorkspaceCache();
      setSessionScope('unknown');
      setLayout(buildDefaultState());
    },
    [isTestEnv]
  );

  useEffect(() => {
    if (isTestEnv || sessionScope === 'unknown') return;
    let active = true;
    if (sessionScope === 'demo') {
      cloudWritableRef.current = false;
      hydratedRef.current = true;
      skipNextUploadRef.current = true;
      // Demo mode strictly reads isolated sessionStorage (never leaks Owner localStorage memos/goals)
      setLayout(loadStoredLayout(true));
      return () => {
        active = false;
      };
    }

    hydratedRef.current = false;
    skipNextUploadRef.current = true;
    setLayout(loadStoredLayout(false));

    // Reuse cloud layout bundled inside /api/v1/bootstrap when available to eliminate an extra RTT.
    if (bootLayoutRef.current) {
      const res = bootLayoutRef.current;
      bootLayoutRef.current = null;
      cloudWritableRef.current = !res.readonly;
      if (res.synced && res.layout && typeof res.layout === 'object') {
        skipNextUploadRef.current = true;
        setLayout(sanitizeState(res.layout));
      }
      hydratedRef.current = true;
      return () => {
        active = false;
      };
    }

    void api
      .getWorkspaceLayout()
      .then((res) => {
        if (!active) return;
        cloudWritableRef.current = !res.readonly;
        if (res.synced && res.layout && typeof res.layout === 'object') {
          skipNextUploadRef.current = true;
          setLayout(sanitizeState(res.layout));
        }
        hydratedRef.current = true;
      })
      .catch(() => {
        if (active) hydratedRef.current = true;
      });

    return () => {
      active = false;
    };
  }, [sessionScope, isTestEnv]);

  // Persist to isolated storage (Demo -> sessionStorage, Owner -> localStorage + SQLite), sync root DOM attributes
  useEffect(() => {
    try {
      if (sessionScope === 'demo') {
        sessionStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(layout));
      } else if (sessionScope === 'owner' || isTestEnv) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
      }
    } catch {
      // ignore storage quota errors
    }
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-density', layout.appearance.density);
      document.documentElement.setAttribute('data-font-scale', layout.appearance.fontScale);
    }
    if (sessionScope !== 'owner' || !hydratedRef.current || !cloudWritableRef.current || isTestEnv) {
      return;
    }
    if (skipNextUploadRef.current) {
      skipNextUploadRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void api.saveWorkspaceLayout(layout).catch(() => {});
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [layout, sessionScope, isTestEnv]);

  const toggleEditMode = useCallback(() => setEditMode((v) => !v), []);
  const openCatalog = useCallback((page: PageKey) => setCatalogPage(page), []);
  const closeCatalog = useCallback(() => setCatalogPage(null), []);
  const openFeatureManager = useCallback(() => setFeatureManagerOpen(true), []);
  const closeFeatureManager = useCallback(() => setFeatureManagerOpen(false), []);
  const openWidgetEditor = useCallback((page: PageKey, widgetId: string) => {
    setEditingWidget({ page, widgetId });
  }, []);
  const closeWidgetEditor = useCallback(() => setEditingWidget(null), []);

  const updateAppearance = useCallback((patch: Partial<WorkspaceAppearance>) => {
    setLayout((prev) => ({
      ...prev,
      appearance: {
        ...prev.appearance,
        ...patch,
        sidebarWidth:
          patch.sidebarWidth !== undefined
            ? Math.max(180, Math.min(280, Math.round(patch.sidebarWidth)))
            : prev.appearance.sidebarWidth,
      },
    }));
  }, []);

  const updateTopBar = useCallback((patch: Partial<TopBarFeatures>) => {
    setLayout((prev) => ({
      ...prev,
      features: {
        ...prev.features,
        topBar: { ...prev.features.topBar, ...patch },
      },
    }));
  }, []);

  const toggleNavItem = useCallback((id: PageKey) => {
    setLayout((prev) => {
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
  }, []);

  const moveNavItem = useCallback((id: PageKey, dir: -1 | 1) => {
    setLayout((prev) => {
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
  }, []);

  const renameNavItem = useCallback((id: PageKey, label: string, shortLabel?: string) => {
    const clean = label.trim();
    if (!clean) return;
    setLayout((prev) => ({
      ...prev,
      features: {
        ...prev.features,
        navItems: prev.features.navItems.map((n) =>
          n.id === id ? { ...n, label: clean, shortLabel: (shortLabel ?? clean.slice(0, 3)).trim() || n.shortLabel } : n
        ),
      },
    }));
  }, []);

  const toggleKpiItem = useCallback((key: KpiMetricKey) => {
    setLayout((prev) => {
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
  }, []);

  const moveKpiItem = useCallback((key: KpiMetricKey, dir: -1 | 1) => {
    setLayout((prev) => {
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
  }, []);

  const renameKpiItem = useCallback((key: KpiMetricKey, label: string) => {
    const clean = label.trim();
    if (!clean) return;
    setLayout((prev) => ({
      ...prev,
      features: {
        ...prev.features,
        cockpitKpis: prev.features.cockpitKpis.map((k) => (k.key === key ? { ...k, label: clean } : k)),
      },
    }));
  }, []);

  const addWidget = useCallback(
    (
      page: PageKey,
      type: WidgetType,
      overrides?: Partial<Pick<WidgetInstance, 'title' | 'subtitle' | 'span' | 'size' | 'accent' | 'config'>>
    ): string => {
      const meta = getCatalogMeta(type);
      const id = `${page}-${type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const instance: WidgetInstance = {
        id,
        type,
        title: overrides?.title,
        subtitle: overrides?.subtitle,
        span: overrides?.span ?? meta?.defaultSpan ?? 6,
        size: overrides?.size ?? meta?.defaultSize ?? 'auto',
        accent: overrides?.accent ?? 'none',
        customHeight: null,
        collapsed: false,
        config: {
          ...(meta?.defaultConfig ? JSON.parse(JSON.stringify(meta.defaultConfig)) : {}),
          ...(overrides?.config ?? {}),
        },
      };
      setLayout((prev) => ({
        ...prev,
        activePreset: 'custom',
        pages: {
          ...prev.pages,
          [page]: [...prev.pages[page], instance],
        },
      }));
      return id;
    },
    []
  );

  const removeWidget = useCallback((page: PageKey, widgetId: string) => {
    setLayout((prev) => ({
      ...prev,
      activePreset: 'custom',
      pages: {
        ...prev.pages,
        [page]: prev.pages[page].filter((w) => w.id !== widgetId),
      },
    }));
    setEditingWidget((cur) => (cur && cur.page === page && cur.widgetId === widgetId ? null : cur));
  }, []);

  const updateWidget = useCallback((page: PageKey, widgetId: string, patch: Partial<WidgetInstance>) => {
    setLayout((prev) => ({
      ...prev,
      activePreset: 'custom',
      pages: {
        ...prev.pages,
        [page]: prev.pages[page].map((w) => {
          if (w.id !== widgetId) return w;
          const mergedConfig =
            patch.config !== undefined ? sanitizeWidgetConfig(w.type as WidgetType, { ...(w.config ?? {}), ...patch.config }) : w.config;
          return {
            ...w,
            ...patch,
            config: mergedConfig,
          };
        }),
      },
    }));
  }, []);

  const reorderWidgets = useCallback((page: PageKey, sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    setLayout((prev) => {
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
  }, []);

  const moveWidget = useCallback((page: PageKey, widgetId: string, dir: -1 | 1) => {
    setLayout((prev) => {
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
  }, []);

  const duplicateWidget = useCallback((page: PageKey, widgetId: string) => {
    setLayout((prev) => {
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
  }, []);

  const applyPreset = useCallback((preset: LayoutPresetId) => {
    const meta = LAYOUT_PRESETS.find((p) => p.id === preset);
    setLayout((prev) => ({
      ...prev,
      activePreset: preset,
      appearance: {
        ...prev.appearance,
        density: meta?.density ?? prev.appearance.density,
      },
      pages: buildPresetPages(preset),
    }));
  }, []);

  const resetPageLayout = useCallback((page: PageKey) => {
    const defPages = buildPresetPages('balanced');
    setLayout((prev) => ({
      ...prev,
      pages: {
        ...prev.pages,
        [page]: defPages[page],
      },
    }));
  }, []);

  const resetAllLayouts = useCallback(() => {
    setLayout(buildDefaultState());
  }, []);

  const exportConfigJson = useCallback(() => JSON.stringify(layout, null, 2), [layout]);

  const importConfigJson = useCallback((jsonText: string): { ok: boolean; error?: string } => {
    try {
      if (typeof jsonText !== 'string' || jsonText.length > MAX_IMPORT_JSON_BYTES) {
        return { ok: false, error: '配置 JSON 超过 128 KB 安全大小限制' };
      }
      const parsed = JSON.parse(jsonText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: '配置 JSON 格式无效' };
      }
      setLayout(sanitizeState(parsed));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'JSON 解析失败' };
    }
  }, []);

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

  return <WorkspaceLayoutContext.Provider value={value}>{children}</WorkspaceLayoutContext.Provider>;
};

export function useWorkspaceLayout() {
  const ctx = useContext(WorkspaceLayoutContext);
  if (!ctx) throw new Error('useWorkspaceLayout must be used within WorkspaceLayoutProvider');
  return ctx;
}
