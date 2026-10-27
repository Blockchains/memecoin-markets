import type { ExitParams } from './momentumCore';
import type { Offer } from './velocityBook';

/** The hold, stop and target that were on the opportunity the moment you entered. */
export type OppPlan = {
  holdH: number;
  lossPct: number;
  targetPct: number;
  name: string;
  symbol: string;
  at: number;
};

const key = (vault: string, asset: number, pos: number) => `pp.opp.${vault.toLowerCase()}.${asset}.${pos}`;

export function writeOppPlan(vault: string, asset: number, pos: number, plan: OppPlan) {
  try { localStorage.setItem(key(vault, asset, pos), JSON.stringify(plan)); } catch { /* private mode */ }
}
export function readOppPlan(vault: string, asset: number, pos: number): OppPlan | null {
  try {
    const s = localStorage.getItem(key(vault, asset, pos));
    if (!s) return null;
    const p = JSON.parse(s) as OppPlan;
    if (!p || typeof p.lossPct !== 'number' || typeof p.targetPct !== 'number' || typeof p.holdH !== 'number') return null;
    return p;
  } catch { return null; }
}
export function clearOppPlan(vault: string, asset: number, pos: number) {
  try { localStorage.removeItem(key(vault, asset, pos)); } catch { /* */ }
}

/** Closes only what that opportunity named: full target, its stop, its hold. Not the slow trend rule. */
export function opportunityExits(plan: OppPlan, base: ExitParams): ExitParams {
  return {
    ...base,
    profitMode: 'full',
    profitTargetPct: plan.targetPct,
    lossExitPct: plan.lossPct,
    maxHoldHours: plan.holdH,
    trendInvalidation: false,
  };
}

type EnterFn = (o: Offer) => void;
let enterFn: EnterFn | null = null;
export function bindOppEnter(fn: EnterFn | null) {
  enterFn = fn;
  return () => { if (enterFn === fn) enterFn = null; };
}
export function runOppEnter(o: Offer) { enterFn?.(o); }
