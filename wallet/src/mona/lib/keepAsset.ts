import { roundTripAt, type CostPay, type FocusSymbol } from './velocityFocus';

const KEEP = new Set(['USDCm', 'WETH', 'WBTC']);

export const assetName = (s: string) => (s === 'WETH' ? 'wETH' : s === 'WBTC' ? 'wBTC' : s === 'USDCm' ? 'USDCm' : s);

function leg(symbol: string, notionalMon: number): number {
  if (symbol === 'MON' || symbol === 'WMON') return 0;
  if (symbol === 'USDCm' || symbol === 'WETH' || symbol === 'WBTC' || symbol === 'cbBTC') {
    return roundTripAt(symbol as FocusSymbol, notionalMon, 'MON' as CostPay) / 2;
  }
  return 0.3;
}

/** Percent the pool charges to move from one coin to another. A direct pool is one leg. Two assets is a hop through WMON. */
export function swapChargePct(from: string, to: string, notionalMon: number): number {
  if (from === to) return 0;
  if (from === 'MON' || to === 'MON' || from === 'WMON' || to === 'MON') return leg(from === 'MON' || from === 'WMON' ? to : from, notionalMon);
  return leg(from, notionalMon) + leg(to, notionalMon);
}

/**
 * Stay in USDCm, wETH or wBTC when the swap costs more than the move it captures.
 * A close captures the open profit or loss. A rotation captures the destination's edge, minus the fee and minus what the held coin is already up.
 */
export function shouldKeep(o: {
  held: string;
  dest: string;
  notionalMon: number;
  pnlPct: number;
  destEdgePct?: number;
}): { keep: boolean; charge: number; text: string } {
  if (!KEEP.has(o.held) || o.held === o.dest) return { keep: o.held === o.dest, charge: 0, text: '' };
  const charge = swapChargePct(o.held, o.dest, o.notionalMon);
  const name = assetName(o.held);
  if (o.dest === 'MON') {
    if (Math.abs(o.pnlPct) <= charge) {
      return { keep: true, charge, text: `Keeping ${name}. The swap costs ${charge.toFixed(2)}% and this move is ${o.pnlPct >= 0 ? '+' : ''}${o.pnlPct.toFixed(2)}%. Nothing was sent.` };
    }
    return { keep: false, charge, text: '' };
  }
  const edge = o.destEdgePct ?? 0;
  const net = edge - charge - Math.max(0, o.pnlPct);
  if (net <= 0) {
    return { keep: true, charge, text: `Keeping ${name}. Converting to ${assetName(o.dest)} is ${net.toFixed(2)}% after a ${charge.toFixed(2)}% swap. Nothing was sent.` };
  }
  return { keep: false, charge, text: '' };
}
