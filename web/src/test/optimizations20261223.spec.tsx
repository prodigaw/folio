import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { csvSafeCell } from '../components/tax/DividendTaxBreakdownBar';
import { computeEquityCurve } from '../components/charts/equityCurveMath';
import { AnimatedNumber } from '../components/ui/Primitives';
import { getQueryPrefs, PreferencesProvider, usePreferences } from '../context/PreferencesContext';
import type { EquitySnapshot } from '../types/api';

describe('2026-12-23 Full-Stack Optimizations & Hardening Regressions', () => {
  it('csvSafeCell guards leading whitespace and newline spreadsheet formula payloads', () => {
    expect(csvSafeCell('=HYPERLINK("https://evil.test")')).toMatch(/^"'=HYPERLINK/);
    expect(csvSafeCell('  =SUM(A1:A10)')).toBe("'  =SUM(A1:A10)");
    expect(csvSafeCell('\n+1+1')).toBe('"\'\n+1+1"');
    expect(csvSafeCell('\t@cmd')).toBe("'\t@cmd");
    expect(csvSafeCell('  -100')).toBe("'  -100");
    expect(csvSafeCell('Normal text')).toBe('Normal text');
    expect(csvSafeCell(42.5)).toBe('42.5');
    expect(csvSafeCell(Number.NaN)).toBe('');
  });

  it('computeEquityCurve calculates total curve, composition, intraday %, and SPY benchmark alpha', () => {
    const rows: EquitySnapshot[] = [
      {
        granularity: 'daily',
        bucket_key: '2026-06-01',
        day: '2026-06-01',
        ts: 1780272000,
        market_value: 80000,
        cost_basis: 70000,
        unrealized_pl: 10000,
        day_change: 500,
        net_cash_flow: 0,
        cash: 20000,
        total: 100000,
        priced_count: 5,
        total_count: 5,
        coverage_ratio: 1,
      },
      {
        granularity: 'daily',
        bucket_key: '2026-06-02',
        day: '2026-06-02',
        ts: 1780358400,
        market_value: 84000,
        cost_basis: 70000,
        unrealized_pl: 14000,
        day_change: 4000,
        net_cash_flow: 0,
        cash: 20000,
        total: 104000,
        priced_count: 5,
        total_count: 5,
        coverage_ratio: 1,
      },
      {
        granularity: 'daily',
        bucket_key: '2026-06-03',
        day: '2026-06-03',
        ts: 1780444800,
        market_value: 86000,
        cost_basis: 70000,
        unrealized_pl: 16000,
        day_change: 2000,
        net_cash_flow: 0,
        cash: 20000,
        total: 106000,
        priced_count: 5,
        total_count: 5,
        coverage_ratio: 1,
      },
    ];

    expect(
      computeEquityCurve({
        rows: rows.slice(0, 1),
        benchSeries: [],
        compareMode: false,
        intradayPctMode: false,
        isSubAccountScoped: false,
        range: '1m',
        showComposition: true,
        showCostLine: true,
        padL: 48,
        padT: 16,
        plotW: 600,
        plotH: 220,
        isMobile: false,
      })
    ).toBeNull();

    const dollarRes = computeEquityCurve({
      rows,
      benchSeries: [],
      compareMode: false,
      intradayPctMode: false,
      isSubAccountScoped: false,
      range: '1m',
      showComposition: true,
      showCostLine: true,
      padL: 48,
      padT: 16,
      plotW: 600,
      plotH: 220,
      isMobile: false,
    });

    expect(dollarRes).not.toBeNull();
    expect(dollarRes!.totalLinePath).toContain('M');
    expect(dollarRes!.mvLinePath).toContain('M');
    expect(dollarRes!.costLinePath).toContain('M');
    expect(dollarRes!.portPctPath).toBe('');

    const res = computeEquityCurve({
      rows,
      benchSeries: [
        { day: '2026-06-01', portfolio_pct: 0, benchmark_pct: 0 },
        { day: '2026-06-02', portfolio_pct: 4.0, benchmark_pct: 1.5 },
        { day: '2026-06-03', portfolio_pct: 6.0, benchmark_pct: 2.0 },
      ],
      compareMode: true,
      intradayPctMode: false,
      isSubAccountScoped: false,
      range: '1m',
      showComposition: true,
      showCostLine: true,
      padL: 48,
      padT: 16,
      plotW: 600,
      plotH: 220,
      isMobile: false,
    });

    expect(res).not.toBeNull();
    expect(res!.pts).toHaveLength(3);
    expect(res!.pts[2].periodDeltaAmt).toBe(6000);
    expect(res!.pts[2].periodDeltaPct).toBeCloseTo(6.0, 2);
    expect(res!.pts[2].alphaPct).toBeCloseTo(4.0, 2);
    expect(res!.totalLinePath).toBe('');
    expect(res!.portPctPath).toContain('M');
    expect(res!.benchPctPath).toContain('M');
  });

  it('PreferencesProvider updates imperative getQueryPrefs() snapshot and AnimatedNumber renders deterministically', () => {
    const Harness = () => {
      const { setCurveRange, setRefreshSec } = usePreferences();
      return (
        <div>
          <button type="button" onClick={() => setCurveRange('6m')}>
            set-6m
          </button>
          <button type="button" onClick={() => setRefreshSec(30)}>
            set-30s
          </button>
          <AnimatedNumber value={1234.56} format={(v) => `$${v.toFixed(2)}`} disabled />
        </div>
      );
    };

    render(
      <PreferencesProvider>
        <Harness />
      </PreferencesProvider>
    );

    expect(screen.getByText('$1234.56')).toBeInTheDocument();
    fireEvent.click(screen.getByText('set-6m'));
    fireEvent.click(screen.getByText('set-30s'));
    expect(getQueryPrefs().curveRange).toBe('6m');
    expect(getQueryPrefs().refreshSec).toBe(30);
  });
});
