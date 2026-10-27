import { useEffect, useRef, useState } from 'react';

/** `1,234.5678|9012` — four main decimals, then four live digits. */
export function formatLive(wei: bigint): string {
  const neg = wei < 0n;
  const v = neg ? -wei : wei;
  const whole = v / 10n ** 18n;
  const frac = (v % 10n ** 18n).toString().padStart(18, '0');
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '−' : ''}${grouped}.${frac.slice(0, 4)}|${frac.slice(4, 8)}`;
}

/**
 * Chain value, then a live tail that keeps moving at `perSec` wei/second
 * (the measured staking accrual, which can be negative). Snaps back on every chain read.
 */
export function LiveMon({ wei, perSec = 0n, testid, className, unit = true, t0, plain = false }: { wei: bigint | null; perSec?: bigint; testid?: string; className?: string; unit?: boolean; /** Shared start time so several counters accrue on the same clock. */ t0?: number; /** `wei` is already the live number. Do not accrue on top. */ plain?: boolean }) {
  const anchor = useRef({ v: 0n, t: 0, per: 0n });
  const [text, setText] = useState<string | null>(wei == null ? null : formatLive(wei));
  useEffect(() => {
    if (plain || wei == null) { if (wei == null) setText(null); return; }
    anchor.current = { v: wei, t: t0 ?? performance.now(), per: perSec };
    setText(formatLive(wei));
  }, [wei, perSec, t0, plain]);
  useEffect(() => {
    if (plain || wei == null) return;
    let raf = 0;
    let last = '';
    const frame = (now: number) => {
      const a = anchor.current;
      const dtMs = Math.max(0, now - a.t);
      const extra = a.per === 0n ? 0n : (a.per * BigInt(Math.floor(dtMs))) / 1000n;
      const next = formatLive(a.v + extra);
      if (next !== last) { last = next; setText(next); }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [wei == null, plain]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = plain && wei != null ? formatLive(wei) : text;
  if (wei == null || shown == null) return <span className={`inline-block h-8 w-40 animate-pulse rounded-lg bg-white/10 ${className ?? ''}`} data-testid={testid ? `${testid}-skeleton` : undefined} />;
  const [main, micro] = shown.split('|');
  const tone = perSec > 0n ? 'text-emerald-300/90' : perSec < 0n ? 'text-red-300/90' : 'text-zinc-500';
  return (
    <span className={className} data-testid={testid} data-live="1">
      <span className="tabular-nums">{main}</span>
      <span className={`ml-px align-baseline text-[0.62em] font-medium tabular-nums ${tone}`}>{micro}</span>
      {unit && <span className="ml-1 align-baseline font-sans text-[0.45em] font-normal text-zinc-500">MON</span>}
    </span>
  );
}
