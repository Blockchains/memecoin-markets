/** USDCm calls from the WMON pool we already read. A buy is a measured rise in MON per USDCm, not a standing card. */

const COST = 0.12;
const samples: { t: number; px: number }[] = [];

export function noteUsd(px: number, now = Date.now()) {
  if (!(px > 0) || !Number.isFinite(px)) return;
  const last = samples[samples.length - 1];
  if (last && now - last.t < 700 && Math.abs(last.px - px) / px < 1e-8) return;
  samples.push({ t: now, px });
  const cut = now - 20 * 60_000;
  while (samples.length > 2 && samples[0].t < cut) samples.shift();
}

function windowPct(ms: number, now: number): number | null {
  const last = samples[samples.length - 1];
  if (!last) return null;
  let ref: { t: number; px: number } | null = null;
  for (const s of samples) {
    if (now - s.t >= ms) ref = s;
    else break;
  }
  if (!ref || !(ref.px > 0) || ref === last) return null;
  return ((last.px - ref.px) / ref.px) * 100;
}

function fmt(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return '–';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
}

export function usdEdge(now = Date.now()): number {
  return Math.max(0, windowPct(15_000, now) ?? 0, windowPct(60_000, now) ?? 0, windowPct(5 * 60_000, now) ?? 0);
}

export type UsdOpp = {
  id: string;
  symbol: 'USDCm';
  name: string;
  why: string;
  focus: boolean;
  score: number;
};

/** One USDCm card. Focus only when the pool move already clears the 0.12% round trip. */
export function usdOffers(risk5: number | null, now = Date.now()): UsdOpp[] {
  const last = samples[samples.length - 1];
  const s15 = windowPct(15_000, now);
  const m1 = windowPct(60_000, now);
  const m5 = windowPct(5 * 60_000, now);
  const px = last ? `${last.px.toFixed(2)} MON` : '…';
  const clocks = `15s ${fmt(s15)}, 1m ${fmt(m1)}, 5m ${fmt(m5)}`;
  if (!last || (s15 == null && m1 == null && m5 == null)) {
    return [{ id: 'usdcm-read', symbol: 'USDCm', name: 'Reading the pool', focus: false, score: 0, why: `USDCm ${px}. A call needs a measured rise of at least ${COST.toFixed(2)}%, the round trip on this pool.` }];
  }
  const turned = m5 != null && m5 <= -0.2 && s15 != null && s15 >= 0.04;
  const riskOff = risk5 != null && risk5 <= -0.3 && ((m1 != null && m1 >= 0.08) || (m5 != null && m5 >= 0.08));
  const push = (s15 != null && s15 >= COST) || (m1 != null && m1 >= 0.15) || (m5 != null && m5 >= COST);
  if (!push && !turned && !riskOff) {
    const drift = Math.max(s15 ?? -1, m1 ?? -1, m5 ?? -1);
    return [{ id: 'usdcm-watch', symbol: 'USDCm', name: 'Pool watch', focus: false, score: Math.max(-1, Math.min(1, drift / 0.5)), why: `USDCm ${px}. ${clocks}. Round trip ${COST.toFixed(2)}%. No buy while the rise is inside the fee.` }];
  }
  const move = Math.max(s15 ?? 0, m1 ?? 0, m5 ?? 0, turned ? 0.12 : 0);
  const name = turned ? 'Dip turned' : riskOff && !push ? 'Majors down, stable bid' : m5 != null && m5 >= COST ? 'Pool 5m bid' : m1 != null && m1 >= 0.15 ? 'Pool minute bid' : '15s push';
  const target = Math.max(0.3, +(move * 1.6).toFixed(2));
  const risk = risk5 == null ? '' : ` ETH 5m ${fmt(risk5)}.`;
  return [{
    id: `usdcm-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    symbol: 'USDCm',
    name,
    focus: true,
    score: Math.max(0.35, Math.min(0.9, 0.35 + move / 0.8)),
    why: `USDCm ${px}. ${clocks}.${risk} The rise clears the ${COST.toFixed(2)}% round trip. Target +${target.toFixed(2)}%, stop −0.20%. Not a forecast.`,
  }];
}
