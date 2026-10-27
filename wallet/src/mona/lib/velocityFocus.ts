/**
 * One clean card per asset, or none.
 * A slower card still needs the Monad pool and the USD tape to agree.
 * A brief card can open on a short tape (about 15s to 5m) when two of those clocks are up and the pool is not hard red.
 * A stacked card needs several independent groups, not the same move counted on two windows.
 * The preferred card is the USD tape leading the Monad pool, with nothing important against it.
 * Positioning, the book, flow and the Monad heat board can shrink a card or close a brief one. They cannot open one.
 * A card still has to clear the round trip at the size about to be sent. Nothing here is a forecast.
 */
export type FocusSymbol = 'WETH' | 'WBTC' | 'cbBTC' | 'SOL' | 'USDCm';
export type CostPay = 'MON' | 'USDC' | 'WMON';
/** 1 USDCm counted as 15 MON. Cheap MON makes the real notional larger, so this understates size and overstates cost. */
export const USDC_MON_EST = 15;

export type FocusView = {
  symbol: FocusSymbol;
  vol: number;
  ext: number;
  r4: number;
  m1: number | null; m5: number | null; m15: number | null;
  s15: number | null; flow: number | null;
  /** Last few minutes of taker buy, top of book, and perp funding. All optional. None of them can open a card. */
  flowN?: number | null;
  book?: number | null;
  spreadBps?: number | null;
  /** Percent per 8h. Positive means longs pay shorts. */
  funding?: number | null;
  /** Perp rich or cheap versus the index, in basis points. */
  basisBps?: number | null;
  /** Open-interest change over about an hour, percent. */
  oi?: number | null;
  /** Long accounts divided by short accounts. */
  ls?: number | null;
  mon5: number | null; mon15: number | null; monH1: number | null;
  /** USD hour and day. Optional so a partial tape still scores. */
  h1?: number | null; h24?: number | null;
  /** The other major: WETH is scored against BTC, WBTC and cbBTC against ETH. */
  peer5?: number | null; peer15?: number | null;
  /** Monad structure. Optional. Absence is not a vote against. */
  rel4?: number | null;
  higherLows?: boolean;
  twoGreen?: boolean;
  nearHigh?: boolean;
  x: number | null; xConf: number;
  crowd: number | null; crowdConf: number; crowdFresh: number | null;
  breadth: number | null; hot: number; nBoard: number;
  /** Median 5m move on the liquid Monad board, percent. Optional. */
  med5?: number | null;
  fear: number | null;
};

export type FocusCall = {
  signal: boolean;
  conviction: number;
  holdH: number;
  lossPct: number;
  targetPct: number;
  name: string;
  family: 'tape' | 'trend' | 'dip' | 'pulse' | 'heat';
  brief: string;
  agrees: number;
};

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const fin = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);
const pct = (x: number | null) => x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`;
const off = (): FocusCall => ({ signal: false, conviction: 0, holdH: 1, lossPct: 1.5, targetPct: 2.4, name: '', family: 'tape', brief: '', agrees: 0 });

export type TapeRead = {
  /** Independent groups that agree. A 5m and a 15m on the same tape are one group, not two. */
  clocks: number;
  conflicts: number;
  accel: number;
  peer: 'with' | 'against' | 'quiet';
  /** USD 15m ahead of the pool, the pool ahead of a flat tape, or the two in line. */
  lead: 'usd' | 'pool' | 'inline' | 'unknown';
  regime: 'impulse' | 'trend' | 'fade' | 'chop' | 'exhaust' | 'quiet';
  stack: boolean;
  line: string;
};

const up = (x: number | null | undefined, bar: number) => fin(x) && x >= bar;

type Side = 'up' | 'down' | 'quiet';
function sideOf(x: number | null | undefined, bar: number): Side {
  if (!fin(x)) return 'quiet';
  if (x >= bar) return 'up';
  if (x <= -bar) return 'down';
  return 'quiet';
}

/**
 * Independent evidence, not a pile of nested windows.
 * Groups are the pool, the pool's hour, the USD tape, the USD hour, taker flow, the peer coin, and the board.
 * Two windows on the same feed count once. Social is not a group. A group that is quiet is not a conflict.
 */
export function readTape(f: FocusView): TapeRead {
  const hourSig = f.vol > 0 ? f.vol / Math.sqrt(24) : 0.4;
  const noise = Math.max(0.08, hourSig / Math.sqrt(12));
  const bar = Math.max(0.02, noise * 0.35);
  const hourBar = Math.max(0.05, noise * 0.55);
  const cluster = (xs: Array<number | null | undefined>, need: number): Side => {
    const ys = xs.filter(fin);
    if (ys.length < 1) return 'quiet';
    const upN = ys.filter(x => x >= bar).length;
    const dnN = ys.filter(x => x <= -bar).length;
    if (upN >= need && dnN === 0) return 'up';
    if (dnN >= need && upN === 0) return 'down';
    return 'quiet';
  };
  const groups: Side[] = [
    cluster([f.mon5, f.mon15], 1),
    sideOf(f.monH1, hourBar),
    cluster([f.m1, f.m5, f.m15], 2),
    sideOf(f.h1, hourBar),
    fin(f.flow) && f.flow >= 0.58 ? 'up' : fin(f.flow) && f.flow <= 0.42 ? 'down' : 'quiet',
    cluster([f.peer5, f.peer15], 1),
    f.nBoard >= 8 && f.breadth != null ? (f.breadth >= 0.55 ? 'up' : f.breadth <= 0.35 ? 'down' : 'quiet') : 'quiet',
  ];
  const clocks = groups.filter(g => g === 'up').length;
  const downs = groups.filter(g => g === 'down').length;
  const conflicts = clocks > 0 ? downs : 0;
  const fresh = fin(f.s15) ? f.s15 : fin(f.m1) ? f.m1 : null;
  const mid = fin(f.m15) ? f.m15 : fin(f.m5) ? f.m5 : null;
  const accel = fresh != null && mid != null ? +Math.tanh((fresh - mid / 3) / 0.1).toFixed(3) : 0;
  const peer: TapeRead['peer'] = groups[5] === 'up' ? 'with' : groups[5] === 'down' ? 'against' : 'quiet';
  const fading = (fin(f.m1) && f.m1 > 0.01 && fin(f.m15) && f.m15 < -0.06)
    || (fin(f.s15) && f.s15 > 0.01 && fin(f.mon15) && f.mon15 < -0.08 && fin(f.m5) && f.m5 < 0);
  const stretched = f.ext > 3.2 && ((fin(f.h24) && f.h24 > 2.5) || (fin(f.monH1) && f.monH1 > 1.4)) && accel < 0.1;
  const impulse = clocks >= 3 && accel > 0.25 && (up(f.s15, 0.02) || up(f.m1, 0.03));
  const trend = clocks >= 3 && up(f.monH1, hourBar) && (up(f.h1, hourBar) || up(f.m15, bar)) && accel > -0.15;
  let regime: TapeRead['regime'] = 'quiet';
  if (fading) regime = 'fade';
  else if (stretched) regime = 'exhaust';
  else if (trend) regime = 'trend';
  else if (impulse) regime = 'impulse';
  else if (clocks <= 1 && downs === 0) regime = 'chop';
  let lead: TapeRead['lead'] = 'unknown';
  if (fin(f.m15) && fin(f.mon15)) {
    const gap = f.m15 - f.mon15;
    if (gap >= 0.08 && f.m15 >= hourBar && f.mon15 > -0.05) lead = 'usd';
    else if (-gap >= 0.08 && f.mon15 >= hourBar && f.m15 < bar) lead = 'pool';
    else lead = 'inline';
  }
  const poolOk = groups[0] === 'up' || (lead === 'usd' && groups[0] !== 'down');
  const stack = clocks >= 4 && conflicts === 0 && poolOk && groups[2] === 'up' && peer !== 'against' && lead !== 'pool'
    && accel > -0.25 && f.ext < 4.2 && regime !== 'fade' && regime !== 'exhaust' && regime !== 'chop';
  const who = f.symbol === 'WETH' ? 'BTC' : 'ETH';
  const leadWord = lead === 'usd' ? 'USD leading the pool' : lead === 'pool' ? 'pool already ahead of the tape' : lead === 'inline' ? 'pool and tape in line' : '';
  const bits = [
    leadWord,
    `${clocks} independent`,
    conflicts ? `${conflicts} against` : 'no conflict',
    accel > 0.2 ? 'still accelerating' : accel < -0.2 ? 'slowing' : '',
    peer === 'with' ? `${who} with it` : peer === 'against' ? `${who} against it` : '',
    f.higherLows && f.twoGreen ? 'higher lows' : f.nearHigh ? 'at the high' : '',
    fin(f.book) && f.book > 0.2 ? 'bids thicker' : fin(f.book) && f.book < -0.25 ? 'offers thicker' : '',
    fin(f.flowN) && f.flowN >= 0.8 ? 'buyers held' : fin(f.flowN) && f.flowN < 0.4 ? 'flow is one minute' : '',
    fin(f.funding) && f.funding > 0.03 ? 'longs paying' : fin(f.funding) && f.funding < -0.01 ? 'shorts paying' : '',
    fin(f.oi) && f.oi >= 0.4 && (fin(f.m15) ? f.m15 > 0 : fin(f.m5) && f.m5 > 0) ? 'open interest rising'
      : fin(f.oi) && f.oi <= -0.4 && (fin(f.m15) ? f.m15 > 0 : false) ? 'short covering'
      : fin(f.oi) && f.oi >= 0.4 && fin(f.m15) && f.m15 < 0 ? 'new shorts' : '',
    fin(f.basisBps) && f.basisBps >= 8 ? 'perp rich' : fin(f.basisBps) && f.basisBps <= -5 ? 'perp cheap' : '',
    fin(f.ls) && f.ls >= 2.2 ? 'accounts long' : fin(f.ls) && f.ls <= 0.75 ? 'accounts short' : '',
    f.nBoard >= 8 && f.breadth != null && f.breadth >= 0.65 ? 'board hot' : f.nBoard >= 8 && f.breadth != null && f.breadth <= 0.35 ? 'board cold' : '',
    regime === 'fade' ? 'newest window fighting the 15m' : regime === 'exhaust' ? 'already stretched' : '',
  ].filter(Boolean);
  return { clocks, conflicts, accel, peer, lead, regime, stack, line: bits.join(' · ') };
}

/**
 * How much the book, the persistence of flow, and the perp position lean on a card that is already open.
 * Capped so none of these can become the reason a card exists. A quiet print adds nothing.
 */
function lean(f: FocusView, mind: TapeRead, tapeMean: number): number {
  let n = 0;
  const pxUp = tapeMean > 0 || (fin(f.m1) && f.m1 > 0) || (fin(f.s15) && f.s15 > 0);
  const crowded = fin(f.funding) && f.funding > 0.05 && (f.ext > 1.5 || (fin(f.h24) && f.h24 > 3));
  if (fin(f.book) && f.book > 0.2 && (!fin(f.spreadBps) || f.spreadBps < 5)) n += 0.03;
  if (fin(f.book) && f.book < -0.25) n -= 0.05;
  if (fin(f.flowN) && f.flowN >= 0.8 && fin(f.flow) && f.flow >= 0.55) n += 0.04;
  if (fin(f.flowN) && f.flowN < 0.4) n -= 0.04;
  if (fin(f.funding) && f.funding > 0.03 && (f.ext > 1 || (fin(f.h24) && f.h24 > 2))) n -= 0.05;
  if (fin(f.funding) && f.funding < -0.01 && pxUp && mind.lead !== 'pool') n += 0.03;
  if (crowded) n -= 0.04;
  if (fin(f.oi) && f.oi >= 0.4 && pxUp && mind.conflicts === 0 && !crowded) n += 0.03;
  if (fin(f.oi) && f.oi <= -0.4 && pxUp) n -= 0.05;
  if (fin(f.oi) && f.oi >= 0.4 && tapeMean < 0) n -= 0.05;
  if (fin(f.basisBps) && f.basisBps >= 8) n -= 0.04;
  if (fin(f.basisBps) && f.basisBps <= -5 && pxUp && mind.conflicts === 0) n += 0.03;
  if (fin(f.ls) && f.ls >= 2.2 && (f.ext > 1 || (fin(f.funding) && f.funding > 0.02))) n -= 0.04;
  if (fin(f.ls) && f.ls <= 0.75 && pxUp && mind.lead !== 'pool') n += 0.03;
  if (mind.accel > 0.35) n += 0.04;
  else if (mind.accel < -0.25) n -= 0.06;
  if (mind.lead === 'usd' && fin(f.book) && f.book < -0.25) n -= 0.04;
  if (f.nBoard >= 8 && fin(f.breadth)) {
    const poolUp = fin(f.mon5) && f.mon5 > 0;
    if (f.breadth >= 0.65 && f.hot >= 2 && poolUp) n += 0.03;
    if (f.breadth <= 0.35) n -= 0.05;
    if (fin(f.med5) && f.med5 <= -0.5 && !poolUp) n -= 0.04;
    if (fin(f.med5) && f.med5 >= 0.4 && poolUp && f.breadth >= 0.55) n += 0.02;
  }
  return +clamp(n, -0.16, 0.1).toFixed(3);
}

/** Round trip in percent at a MON notional. From measured PancakeSwap quotes, not a live quote. */
export function roundTripAt(symbol: FocusSymbol, notionalMon: number, pay: CostPay): number {
  const n = Number.isFinite(notionalMon) ? notionalMon : 0;
  let cost = 50;
  if (symbol === 'WETH') cost = n >= 0.05 ? 0.12 : 0.8;
  else if (symbol === 'USDCm') cost = 0.12;
  else if (symbol === 'WBTC') cost = n >= 30 ? 0.35 : n >= 10 ? 0.6 : n >= 1 ? 7.5 : 23;
  else if (symbol === 'cbBTC') cost = n >= 10 ? 0.8 : n >= 1 ? 7.3 : 20;
  else cost = n <= 0.05 ? 1.2 : n <= 0.1 ? 6.6 : 40;
  if (pay === 'USDC') cost = symbol === 'WETH' ? Math.max(cost, 0.8) : Math.max(cost, cost + 0.25);
  return +cost.toFixed(2);
}

/** True when a round trip at this size is small enough to sign. SOL never is: its Monad pool is too thin. */
export function feeOk(symbol: FocusSymbol, notionalMon: number, pay: CostPay): boolean {
  if (symbol === 'SOL') return false;
  return roundTripAt(symbol, notionalMon, pay) <= 1.25;
}

export function tradable(symbol: FocusSymbol, notionalMon: number, pay: CostPay, targetPct: number): boolean {
  const cost = roundTripAt(symbol, notionalMon, pay);
  return feeOk(symbol, notionalMon, pay) && targetPct >= cost * 2;
}

export function decideFocus(f: FocusView): FocusCall {
  if (f.symbol === 'SOL') return off();
  const tapeXs = [f.m1, f.m5, f.m15].filter(fin);
  if (tapeXs.length < 2 || (!fin(f.mon5) && !fin(f.mon15))) return off();

  const hourSig = f.vol > 0 ? f.vol / Math.sqrt(24) : 0.4;
  const noise = Math.max(0.08, hourSig / Math.sqrt(12));
  const signOf = (x: number) => (x > 0.02 ? 1 : x < -0.02 ? -1 : 0);
  const tapeSigns = tapeXs.map(signOf);
  const tapeUpN = tapeSigns.filter(s => s > 0).length;
  const tapeDownN = tapeSigns.filter(s => s < 0).length;
  const tapeMean = tapeXs.reduce((a, b) => a + b, 0) / tapeXs.length;
  const tapeAgree = tapeUpN >= 2 && tapeDownN === 0;
  const tapeDown = tapeDownN >= 2 && tapeMean < 0;
  const shortVenue = [f.mon5, f.mon15].filter(fin);
  const venueMean = shortVenue.reduce((a, b) => a + b, 0) / Math.max(1, shortVenue.length);
  const venueDown = (fin(f.mon5) && f.mon5 < -0.05) || (fin(f.mon15) && f.mon15 < -0.08);
  const hardRed = (fin(f.mon5) && f.mon5 < -0.2) || (fin(f.mon15) && f.mon15 < -0.3);

  const poolConfirms = !venueDown && shortVenue.length > 0 && venueMean >= Math.max(0.05, noise * 0.45) && shortVenue.some(x => x > 0.02);
  const tapeConfirms = tapeAgree && tapeMean >= Math.max(0.04, noise * 0.4);
  const microConfirms = fin(f.s15) && f.s15 >= Math.max(0.02, noise * 0.3) && !(fin(f.flow) && f.flow < 0.45);
  const flowConfirms = microConfirms && fin(f.flow) && f.flow >= 0.58;
  const reversal = f.r4 < -0.4 && fin(f.m5) && f.m5 > Math.max(0.04, noise * 0.7) && fin(f.mon5) && f.mon5 > 0.02 && !venueDown && (!fin(f.flow) || f.flow >= 0.52);

  const labels: string[] = [];
  if (poolConfirms) labels.push('Monad pool');
  if (tapeConfirms) labels.push('USD tape');
  if (flowConfirms) labels.push('taker buy');
  else if (microConfirms) labels.push('15s');
  if (f.breadth != null && f.nBoard >= 8 && f.breadth >= 0.55) labels.push('board');
  if (reversal) labels.push('reversal');

  let on = !venueDown && !tapeDown && poolConfirms && (tapeConfirms || microConfirms) && labels.filter(l => l !== 'reversal').length >= 2;
  if (reversal && poolConfirms) on = true;
  if (labels.length < 2) on = false;

  const microUp = fin(f.s15) && f.s15 >= 0.015 && !(fin(f.flow) && f.flow < 0.42);
  const minuteUp = fin(f.m1) && f.m1 >= 0.015;
  const fiveUp = fin(f.m5) && f.m5 > 0 && !tapeDown;
  const shortVotes = [microUp, minuteUp, fiveUp].filter(Boolean).length;
  const poolSoft = shortVenue.length > 0 && venueMean > -0.08;
  let shortOn = !hardRed && poolSoft && shortVotes >= 2 && (microUp || minuteUp);
  const mind = readTape(f);
  if (mind.conflicts >= 2 && !reversal) shortOn = false;
  if (shortOn && mind.regime === 'fade' && venueMean <= 0 && fin(f.m15) && f.m15 < -0.1) shortOn = false;
  if (shortOn && mind.lead === 'pool') shortOn = false;
  if (on && mind.lead === 'pool' && !tapeConfirms && !reversal) on = false;
  const flowBlip = fin(f.flowN) && f.flowN < 0.4;
  const wide = fin(f.spreadBps) && f.spreadBps > 12;
  const offers = fin(f.book) && f.book < -0.25;
  const crowded = fin(f.funding) && f.funding > 0.05 && (f.ext > 1.5 || (fin(f.h24) && f.h24 > 3));
  const flowReal = flowConfirms && !flowBlip;
  if (on && !tapeConfirms && (flowBlip || wide || offers) && !reversal) on = false;
  if (shortOn && (offers || (flowBlip && !minuteUp))) shortOn = false;
  const stackOn = !on && mind.stack && !hardRed && !venueDown && !tapeDown;
  let leadOn = !on && !stackOn && mind.lead === 'usd' && mind.conflicts === 0 && !hardRed && !venueDown && !tapeDown
    && tapeMean >= Math.max(0.04, noise * 0.4) && mind.peer !== 'against' && mind.regime !== 'fade' && mind.regime !== 'exhaust';
  const nudge = lean(f, mind, tapeMean);
  const coldBoard = f.nBoard >= 8 && fin(f.breadth) && f.breadth <= 0.28 && fin(f.med5) && f.med5 <= -0.6;
  const boardCold = f.nBoard >= 8 && fin(f.breadth) && f.breadth <= 0.35;
  const poolFlat = fin(f.mon5) && f.mon5 <= 0;
  if (nudge <= -0.12 || (coldBoard && !on)) { shortOn = false; leadOn = false; }
  if (boardCold || poolFlat || mind.conflicts > 0) shortOn = false;
  if (offers && flowBlip) leadOn = false;

  const squash = (move: number, scale: number) => Math.tanh(move / scale);
  let social = 0;
  if (fin(f.x) && f.xConf >= 0.05) social += clamp(f.x, -1, 1) * Math.min(0.1, f.xConf);
  if (fin(f.crowd) && f.crowdConf >= 0.2) social += clamp(f.crowd, -1, 1) * 0.06 * (fin(f.crowdFresh) && f.crowdFresh > 0.25 ? 1 : 0.45);
  social = clamp(social, -0.12, 0.12);
  if (social < -0.05 && labels.filter(l => l !== 'reversal' && l !== 'board').length < 3 && !stackOn && !leadOn) on = false;
  if (!on && !shortOn && !stackOn && !leadOn) return off();

  const who = f.symbol === 'WETH' ? 'BTC' : 'ETH';
  if (!on && shortOn && !stackOn && !leadOn) {
    const impulse = Math.max(f.s15 ?? 0, f.m1 ?? 0, f.m5 ?? 0, 0);
    let conviction = +clamp(0.34 + squash(impulse, 0.08) * 0.22 + nudge, 0.3, 0.74).toFixed(3);
    if (mind.peer === 'with') conviction = +Math.min(0.74, conviction + 0.04).toFixed(3);
    if (mind.peer === 'against') conviction = +Math.max(0.3, conviction - 0.06).toFixed(3);
    if (mind.regime === 'impulse') conviction = +Math.min(0.74, conviction + 0.03).toFixed(3);
    const bits = [microUp ? '15s' : '', minuteUp ? '1m' : '', fiveUp ? '5m' : ''].filter(Boolean);
    const brief = `${mind.line}. ${bits.join(' · ')}. Brief hold. Monad 5m ${pct(f.mon5)}, 15m ${pct(f.mon15)}. USD 1m ${pct(f.m1)}, 5m ${pct(f.m5)}, 15m ${pct(f.m15)}${fin(f.flow) ? `, taker buy ${Math.round(f.flow * 100)}%` : ''}${mind.peer === 'with' ? `. ${who} agrees` : ''}. Hold 0.25h, stop −1.1%, target +1.6%. Not a forecast.`;
    return { signal: true, conviction, holdH: 0.25, lossPct: 1.1, targetPct: 1.6, name: mind.regime === 'impulse' ? 'Short impulse' : 'Short tape', family: 'pulse', brief, agrees: Math.min(4, Math.max(shortVotes, mind.clocks)) };
  }

  let raw = squash(Math.max(venueMean, 0), 0.32) * 0.44
    + squash(Math.max(tapeMean, 0), 0.26) * 0.32
    + (microConfirms && !flowBlip ? squash(Math.max(f.s15 ?? 0, 0), 0.08) * (flowReal ? 0.16 : 0.1) : 0)
    + (f.breadth != null && f.breadth > 0.5 ? squash((f.breadth - 0.5) * 2, 0.5) * 0.06 : 0)
    + Math.max(social, 0);
  if (stackOn && !on) raw = 0.4 + Math.min(0.18, Math.max(0, mind.clocks - 4) * 0.04) + Math.max(0, mind.accel) * 0.05;
  if (leadOn && !on) raw = 0.5 + Math.min(0.12, mind.clocks * 0.02);
  if (mind.clocks >= 5 && mind.conflicts === 0) raw += 0.06;
  else if (mind.clocks >= 3) raw += 0.03;
  if (on && mind.regime === 'trend' && mind.clocks >= 4 && mind.conflicts === 0 && mind.lead !== 'pool' && !crowded) raw += 0.1;
  if (mind.lead === 'usd' && mind.conflicts === 0) raw += 0.05;
  if (mind.lead === 'pool') raw -= 0.06;
  if (mind.conflicts) raw -= 0.05 * mind.conflicts;
  raw += nudge;
  if (f.higherLows && f.twoGreen && (on || stackOn || leadOn)) raw += 0.03;
  if (mind.peer === 'with' && mind.conflicts === 0) raw += 0.03;
  if (mind.regime === 'exhaust') raw -= 0.05;
  if (mind.regime === 'fade') raw -= 0.06;
  if (f.hot >= 3 && f.breadth != null && f.breadth >= 0.5) raw += 0.03;
  if (f.ext > 3 && !reversal) raw -= Math.min(0.16, (f.ext - 3) / 25);
  if (fin(f.fear) && f.fear >= 78 && f.ext > 1 && !reversal) raw -= 0.04;
  if (social < 0) raw += social;
  if (!stackOn && labels.filter(l => l !== 'reversal').length < 3) raw -= 0.04;
  if (reversal) raw = clamp(Math.max(raw, 0.46), 0, 0.6);
  const conviction = +clamp(raw, 0, 0.95).toFixed(3);
  if (conviction < 0.32) {
    if (!shortOn) return off();
    const impulse = Math.max(f.s15 ?? 0, f.m1 ?? 0, f.m5 ?? 0, 0);
    return { signal: true, conviction: +clamp(0.34 + squash(impulse, 0.08) * 0.22 + nudge, 0.3, 0.74).toFixed(3), holdH: 0.25, lossPct: 1.1, targetPct: 1.6, name: 'Short tape', family: 'pulse', brief: `${mind.line}. Brief hold. Monad 5m ${pct(f.mon5)}, 15m ${pct(f.mon15)}. USD 1m ${pct(f.m1)}, 5m ${pct(f.m5)}. Hold 0.25h, stop −1.1%, target +1.6%. Not a forecast.`, agrees: Math.min(4, Math.max(shortVotes, mind.clocks)) };
  }

  const slow = fin(f.monH1) && f.monH1 > 0.15 && fin(f.m15) && f.m15 > 0.05 && (tapeConfirms || mind.stack);
  const impulseCard = mind.regime === 'impulse' && !reversal && !slow && mind.lead !== 'usd';
  const holdH = reversal ? 1.5 : mind.lead === 'usd' && mind.conflicts === 0 ? 1 : slow ? 2 : impulseCard ? 0.5 : microConfirms && !tapeConfirms ? 0.5 : 1;
  let lossPct = +clamp(Math.max(1.2, hourSig * 0.85), 1.2, 3.2).toFixed(2);
  if (reversal) lossPct = Math.max(lossPct, 1.8);
  if (impulseCard) lossPct = +clamp(Math.min(lossPct, 1.7), 1.2, 1.7).toFixed(2);
  let targetPct = +clamp(Math.max(lossPct * 1.8, impulseCard ? 1.8 : 2.2), impulseCard ? 1.8 : 2.2, 5.5).toFixed(2);
  if (mind.regime === 'exhaust') targetPct = +Math.min(targetPct, +(lossPct * 1.7).toFixed(2)).toFixed(2);
  const stacked = mind.stack && mind.clocks >= 4 && mind.conflicts === 0 && mind.lead !== 'pool';
  const name = reversal ? 'Dip turned, pool confirms'
    : mind.lead === 'usd' && mind.conflicts === 0 ? 'USD leading the pool'
    : stacked && (slow || mind.regime === 'trend') ? 'Full stack'
    : stacked && mind.regime === 'impulse' ? 'Impulse, clocks agree'
    : mind.peer === 'with' && mind.clocks >= 3 && mind.conflicts === 0 ? 'Pool, tape and peer'
    : slow ? 'Pool and higher tape agree'
    : flowReal ? 'Pool, tape and flow'
    : stackOn ? 'Clocks agree'
    : 'Pool and tape agree';
  const family = reversal ? 'dip' : slow || name === 'Full stack' || name === 'USD leading the pool' ? 'trend' : impulseCard || microConfirms ? 'pulse' : 'tape';
  const socialLine = social > 0.04 ? ' Social is with it, not the reason.' : social < -0.04 ? ' Social is against it, so this stays smaller.' : '';
  const brief = `${mind.line}. ${labels.join(' · ') || 'Stacked clocks'}. Monad 5m ${pct(f.mon5)}, 15m ${pct(f.mon15)}, 1h ${pct(f.monH1)}. USD 1m ${pct(f.m1)}, 5m ${pct(f.m5)}, 15m ${pct(f.m15)}${fin(f.h1) ? `, 1h ${pct(f.h1)}` : ''}${fin(f.flow) ? `, taker buy ${Math.round(f.flow * 100)}%` : ''}${fin(f.funding) ? `, funding ${f.funding >= 0 ? '+' : ''}${f.funding.toFixed(3)}%/8h` : ''}${fin(f.oi) ? `, open interest ${f.oi >= 0 ? '+' : ''}${f.oi.toFixed(2)}%/1h` : ''}${fin(f.basisBps) ? `, basis ${f.basisBps >= 0 ? '+' : ''}${f.basisBps.toFixed(1)} bps` : ''}. Hold ${holdH}h, stop −${lossPct}%, target +${targetPct}%.${socialLine} Not a forecast.`;
  return { signal: true, conviction, holdH, lossPct: +lossPct, targetPct: +targetPct, name, family, brief, agrees: Math.min(4, Math.max(labels.filter(l => l !== 'reversal').length + (reversal ? 1 : 0), mind.clocks)) };
}

type Ranked = { id: string; symbol: FocusSymbol; focus: boolean; conviction: number; targetPct: number };

/** Cheapest volatile wrapper first. SOL is last: its pool fee is the trade. */
export const costRank = (symbol: FocusSymbol) => (symbol === 'WETH' ? 0 : symbol === 'WBTC' ? 1 : symbol === 'cbBTC' ? 2 : symbol === 'USDCm' ? 3 : 9);

/** Up to three clean cards. The cheapest wrapper that clears the round trip is taken first. */
export function selectFocus<T extends Ranked>(offers: T[], stick: string[], notionalMon: number, pay: CostPay): T[] {
  const picks = offers.filter(o => o.focus && tradable(o.symbol, notionalMon, pay, o.targetPct));
  const by = new Map(picks.map(o => [o.symbol, o]));
  const ranked = [...picks].sort((a, b) => costRank(a.symbol) - costRank(b.symbol) || b.conviction - a.conviction);
  let kept: T[] = [];
  const seen = new Set<string>();
  for (const s of stick) {
    const o = by.get(s as FocusSymbol);
    if (!o || seen.has(o.symbol)) continue;
    kept.push(o);
    seen.add(o.symbol);
  }
  const dearest = () => kept.reduce((a, b) => costRank(a.symbol) >= costRank(b.symbol) ? a : b);
  for (const o of ranked) {
    if (seen.has(o.symbol)) continue;
    if (kept.length < 3) { kept.push(o); seen.add(o.symbol); continue; }
    const w = dearest();
    if (costRank(o.symbol) < costRank(w.symbol)) {
      kept = kept.filter(k => k.symbol !== w.symbol);
      seen.delete(w.symbol);
      kept.push(o);
      seen.add(o.symbol);
    }
  }
  kept.sort((a, b) => costRank(a.symbol) - costRank(b.symbol) || b.conviction - a.conviction);
  return kept.slice(0, 3);
}
