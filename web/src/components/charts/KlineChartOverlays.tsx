import React, { useImperativeHandle, useState } from 'react';
import type { KlineRange } from '../../context/PreferencesContext';
import { fmtCompactNumber, fmtPrice } from '../../utils/format';
import { fmtBarTimestamp } from './klineUtils';

export interface CrosshairPctBadgeState {
  top: number;
  left: number;
  maxWidth: number;
  placement: 'below' | 'above';
  text: string;
  direction: 'up' | 'down' | 'flat';
}

export interface CrosshairPctBadgeHandle {
  update: (next: CrosshairPctBadgeState | null) => void;
}

export const CrosshairPctBadge = React.memo(
  React.forwardRef<CrosshairPctBadgeHandle>((_, ref) => {
    const [state, setState] = useState<CrosshairPctBadgeState | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        update: (next) => {
          setState((prev) => {
            if (prev === null && next === null) return prev;
            if (
              prev &&
              next &&
              prev.top === next.top &&
              prev.left === next.left &&
              prev.maxWidth === next.maxWidth &&
              prev.placement === next.placement &&
              prev.text === next.text &&
              prev.direction === next.direction
            ) {
              return prev;
            }
            return next;
          });
        },
      }),
      []
    );

    if (!state) return null;

    const accentVar =
      state.direction === 'up'
        ? 'var(--market-up)'
        : state.direction === 'down'
        ? 'var(--market-down)'
        : null;

    const badgeStyle: React.CSSProperties = accentVar
      ? {
          top: `${state.top}px`,
          left: `${state.left}px`,
          maxWidth: `${state.maxWidth}px`,
          color: accentVar,
          backgroundColor: `color-mix(in srgb, var(--surface-raised) 94%, ${accentVar} 6%)`,
          boxShadow: `0 1px 4px rgba(0, 0, 0, 0.16), inset 0 0 0 1px color-mix(in srgb, ${accentVar} 45%, var(--border-strong))`,
        }
      : {
          top: `${state.top}px`,
          left: `${state.left}px`,
          maxWidth: `${state.maxWidth}px`,
          color: 'var(--text-secondary)',
          backgroundColor: 'color-mix(in srgb, var(--surface-raised) 94%, transparent)',
          boxShadow: '0 1px 4px rgba(0, 0, 0, 0.16), inset 0 0 0 1px var(--border-strong)',
        };

    return (
      <div
        data-testid="kline-crosshair-pct-badge"
        data-direction={state.direction}
        data-placement={state.placement}
        aria-hidden="true"
        className="pointer-events-none select-none absolute z-10 num inline-flex items-center whitespace-nowrap rounded-[4px] px-[5px] py-[2px] text-[10px] font-semibold leading-[13px] tracking-tight"
        style={badgeStyle}
      >
        {state.text}
      </div>
    );
  })
);
CrosshairPctBadge.displayName = 'CrosshairPctBadge';

export interface HoverOhlcSnapshot {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number;
  volume: number;
}

export interface HoverOhlcStripHandle {
  update: (next: HoverOhlcSnapshot | null) => void;
}

export const HoverOhlcStrip = React.memo(
  React.forwardRef<
    HoverOhlcStripHandle,
    { fallback: HoverOhlcSnapshot | null; range: KlineRange; timezone: string }
  >(({ fallback, range, timezone }, ref) => {
    const [hover, setHover] = useState<HoverOhlcSnapshot | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        update: (next) => {
          setHover((prev) => {
            if (prev === null && next === null) return prev;
            if (
              prev &&
              next &&
              prev.ts === next.ts &&
              prev.close === next.close &&
              prev.volume === next.volume
            ) {
              return prev;
            }
            return next;
          });
        },
      }),
      []
    );

    const stripOhlc = hover ?? fallback;
    if (!stripOhlc) return null;

    const stripDelta = stripOhlc.close - stripOhlc.prevClose;
    const stripPct = stripOhlc.prevClose > 0 ? (stripDelta / stripOhlc.prevClose) * 100 : 0;
    const stripAmp =
      stripOhlc.prevClose > 0 ? ((stripOhlc.high - stripOhlc.low) / stripOhlc.prevClose) * 100 : 0;

    return (
      <div
        data-testid="kline-ohlc-strip"
        className="hidden sm:flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1 text-[11px] num"
        style={{
          borderBottom: '1px solid var(--border)',
          backgroundColor: 'var(--surface-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        <span style={{ color: 'var(--text-muted)' }}>
          {fmtBarTimestamp(stripOhlc.ts, range, timezone)}
        </span>
        <span>
          开 <strong style={{ color: 'var(--text)' }}>{fmtPrice(stripOhlc.open)}</strong>
        </span>
        <span>
          高 <strong style={{ color: 'var(--market-up)' }}>{fmtPrice(stripOhlc.high)}</strong>
        </span>
        <span>
          低 <strong style={{ color: 'var(--market-down)' }}>{fmtPrice(stripOhlc.low)}</strong>
        </span>
        <span>
          收{' '}
          <strong style={{ color: stripDelta >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
            {fmtPrice(stripOhlc.close)}
          </strong>
        </span>
        <span style={{ color: stripDelta >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
          {stripDelta >= 0 ? '+' : ''}
          {stripDelta.toFixed(2)} ({stripPct >= 0 ? '+' : ''}
          {stripPct.toFixed(2)}%)
        </span>
        <span>
          振幅 <strong style={{ color: 'var(--text)' }}>{stripAmp.toFixed(2)}%</strong>
        </span>
        {stripOhlc.volume > 0 && (
          <span>
            量 <strong style={{ color: 'var(--text)' }}>{fmtCompactNumber(stripOhlc.volume)}</strong>
          </span>
        )}
      </div>
    );
  })
);
HoverOhlcStrip.displayName = 'HoverOhlcStrip';
