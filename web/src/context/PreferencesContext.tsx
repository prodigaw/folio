import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { CostBasisMethod, CurveRange } from '../types/api';

export type ThemeMode = 'light' | 'dark' | 'system';
export type UpDownMode = 'us' | 'cn';
export type TableViewMode = 'detail' | 'value' | 'income';
export type KlineRange = 'day' | 'week' | '60m' | '5m';
export type SubIndicator = 'none' | 'macd' | 'rsi';
export type BenchmarkSymbol = '' | 'SPY' | 'QQQ';

export interface ToastItem {
  id: number;
  tone: 'success' | 'danger' | 'warning' | 'info';
  message: string;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface ConfirmState extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

interface PreferencesContextValue {
  theme: ThemeMode;
  resolvedTheme: 'light' | 'dark';
  setTheme: (m: ThemeMode) => void;
  cycleTheme: () => void;

  updown: UpDownMode;
  setUpdown: (m: UpDownMode) => void;

  privacy: boolean;
  setPrivacy: (v: boolean) => void;
  togglePrivacy: () => void;

  refreshSec: number;
  setRefreshSec: (s: number) => void;

  tableView: TableViewMode;
  setTableView: (v: TableViewMode) => void;

  posLayout: 'table' | 'cards';
  setPosLayout: (v: 'table' | 'cards') => void;

  curveRange: CurveRange;
  setCurveRange: (r: CurveRange) => void;

  benchmark: BenchmarkSymbol;
  setBenchmark: (b: BenchmarkSymbol) => void;

  klineRange: KlineRange;
  setKlineRange: (r: KlineRange) => void;

  subInd: SubIndicator;
  setSubInd: (s: SubIndicator) => void;

  showBoll: boolean;
  setShowBoll: (b: boolean) => void;

  accountScope: string;
  setAccountScope: (scope: string) => void;

  sidebarCollapsed: boolean;
  setSidebarCollapsed: (c: boolean) => void;

  ledgerMethod: CostBasisMethod;
  setLedgerMethod: (m: CostBasisMethod) => void;

  toasts: ToastItem[];
  toast: (message: string, tone?: ToastItem['tone']) => void;
  dismissToast: (id: number) => void;

  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  confirmState: ConfirmState | null;
  resolveConfirm: (ok: boolean) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

function readLS<T extends string>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return (v !== null ? (v as T) : fallback);
  } catch {
    return fallback;
  }
}

function writeLS(key: string, val: string) {
  try {
    localStorage.setItem(key, val);
  } catch {
    // ignore storage errors
  }
}

export const PreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<ThemeMode>(() => readLS('folio.theme', 'dark'));
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  );
  const [updown, setUpdownState] = useState<UpDownMode>(() => readLS('folio.updown', 'us'));
  const [privacy, setPrivacyState] = useState<boolean>(() => readLS<string>('folio.privacy', '0') === '1');
  const [refreshSec, setRefreshSecState] = useState<number>(() => {
    const n = Number(readLS<string>('folio.refreshSec', '10'));
    return [5, 10, 30, 60].includes(n) ? n : 10;
  });
  const [tableView, setTableViewState] = useState<TableViewMode>(() => readLS<TableViewMode>('folio.tableView', 'detail'));
  const [posLayout, setPosLayoutState] = useState<'table' | 'cards'>(() => readLS<'table' | 'cards'>('folio.posLayout', 'table'));
  const [curveRange, setCurveRangeState] = useState<CurveRange>(() => {
    const saved = readLS<CurveRange>('folio.curveRange', '1m');
    return (['1d', '1w', '1m', '6m', 'ytd'] as CurveRange[]).includes(saved) ? saved : '1m';
  });
  const [benchmark, setBenchmarkState] = useState<BenchmarkSymbol>(() => readLS<BenchmarkSymbol>('folio.curveBenchmark', ''));
  const [klineRange, setKlineRangeState] = useState<KlineRange>(() => readLS<KlineRange>('folio.klineRange', 'day'));
  const [subInd, setSubIndState] = useState<SubIndicator>(() => readLS<SubIndicator>('folio.subInd', 'macd'));
  const [showBoll, setShowBollState] = useState<boolean>(() => readLS<string>('folio.boll', '0') === '1');
  const [accountScope, setAccountScopeState] = useState<string>(() => readLS<string>('folio.accountScope', 'ALL'));
  const [sidebarCollapsed, setSidebarCollapsedState] = useState<boolean>(() => readLS<string>('folio.sidebarCollapsed', '0') === '1');
  const [ledgerMethod, setLedgerMethodState] = useState<CostBasisMethod>(() => readLS<CostBasisMethod>('folio.ledgerMethod', 'hifo'));

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const resolvedTheme: 'light' | 'dark' = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    document.documentElement.setAttribute('data-updown', updown);
  }, [resolvedTheme, updown]);

  const setTheme = useCallback((m: ThemeMode) => { setThemeState(m); writeLS('folio.theme', m); }, []);
  const cycleTheme = useCallback(() => { setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'); }, [resolvedTheme, setTheme]);
  const setUpdown = useCallback((m: UpDownMode) => { setUpdownState(m); writeLS('folio.updown', m); }, []);
  const setPrivacy = useCallback((v: boolean) => { setPrivacyState(v); writeLS('folio.privacy', v ? '1' : '0'); }, []);
  const togglePrivacy = useCallback(() => setPrivacy(!privacy), [privacy, setPrivacy]);
  const setRefreshSec = useCallback((s: number) => { setRefreshSecState(s); writeLS('folio.refreshSec', String(s)); }, []);
  const setTableView = useCallback((v: TableViewMode) => { setTableViewState(v); writeLS('folio.tableView', v); }, []);
  const setPosLayout = useCallback((v: 'table' | 'cards') => { setPosLayoutState(v); writeLS('folio.posLayout', v); }, []);
  const setCurveRange = useCallback((r: CurveRange) => { setCurveRangeState(r); writeLS('folio.curveRange', r); }, []);
  const setBenchmark = useCallback((b: BenchmarkSymbol) => { setBenchmarkState(b); writeLS('folio.curveBenchmark', b); }, []);
  const setKlineRange = useCallback((r: KlineRange) => { setKlineRangeState(r); writeLS('folio.klineRange', r); }, []);
  const setSubInd = useCallback((s: SubIndicator) => { setSubIndState(s); writeLS('folio.subInd', s); }, []);
  const setShowBoll = useCallback((b: boolean) => { setShowBollState(b); writeLS('folio.boll', b ? '1' : '0'); }, []);
  const setAccountScope = useCallback((scope: string) => { setAccountScopeState(scope || 'ALL'); writeLS('folio.accountScope', scope || 'ALL'); }, []);
  const setSidebarCollapsed = useCallback((c: boolean) => { setSidebarCollapsedState(c); writeLS('folio.sidebarCollapsed', c ? '1' : '0'); }, []);
  const setLedgerMethod = useCallback((m: CostBasisMethod) => { setLedgerMethodState(m); writeLS('folio.ledgerMethod', m); }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((message: string, tone: ToastItem['tone'] = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, tone, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const confirm = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({ ...opts, resolve });
    });
  }, []);

  const resolveConfirm = useCallback((ok: boolean) => {
    setConfirmState((cur) => {
      if (cur) cur.resolve(ok);
      return null;
    });
  }, []);

  const value = useMemo<PreferencesContextValue>(
    () => ({
      theme, resolvedTheme, setTheme, cycleTheme,
      updown, setUpdown,
      privacy, setPrivacy, togglePrivacy,
      refreshSec, setRefreshSec,
      tableView, setTableView,
      posLayout, setPosLayout,
      curveRange, setCurveRange,
      benchmark, setBenchmark,
      klineRange, setKlineRange,
      subInd, setSubInd,
      showBoll, setShowBoll,
      accountScope, setAccountScope,
      sidebarCollapsed, setSidebarCollapsed,
      ledgerMethod, setLedgerMethod,
      toasts, toast, dismissToast,
      confirm, confirmState, resolveConfirm,
    }),
    [
      theme, resolvedTheme, setTheme, cycleTheme,
      updown, setUpdown, privacy, setPrivacy, togglePrivacy,
      refreshSec, setRefreshSec, tableView, setTableView,
      posLayout, setPosLayout, curveRange, setCurveRange,
      benchmark, setBenchmark, klineRange, setKlineRange,
      subInd, setSubInd, showBoll, setShowBoll,
      accountScope, setAccountScope, sidebarCollapsed, setSidebarCollapsed,
      ledgerMethod, setLedgerMethod,
      toasts, toast, dismissToast, confirm, confirmState, resolveConfirm,
    ]
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
};

export function usePreferences() {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error('usePreferences must be used within PreferencesProvider');
  return ctx;
}
