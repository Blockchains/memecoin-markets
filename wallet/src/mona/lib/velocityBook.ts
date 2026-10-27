/**
 * Velocity book: 121 high-risk templates × WETH, WBTC and cbBTC.
 * The fast layer is a ~15s trade pulse, the forming minute's taker-buy share, and the Monad pool board
 * (GeckoTerminal trending/new/top plus DexScreener on the four pools this desk can swap).
 * A pass is an offer. SOL is not in the book: its Monad pool is too thin to clear a round trip.
 */
import type { Candle } from './momentumCore.ts';
import { polarity } from './sentiment.ts';
import { decideFocus, tradable, type FocusView } from './velocityFocus.ts';

export const STRATEGIES = 121;
export const BOOK_SIZE = STRATEGIES * 3;
export const VELOCITY_SYMBOLS = ['WETH', 'WBTC', 'cbBTC', 'SOL'] as const;
export type VSymbol = (typeof VELOCITY_SYMBOLS)[number];
export type TapeKey = 'ETH' | 'BTC' | 'SOL';
const TAPE_OF: Record<VSymbol, TapeKey> = { WETH: 'ETH', WBTC: 'BTC', cbBTC: 'BTC', SOL: 'SOL' };

export type TapeLeg = {
  px: number | null; m1: number | null; m5: number | null; m15: number | null; h1: number | null; h24: number | null;
  /** Percent move across the last ~15 seconds of polled trades. Null until two samples exist. */
  s15: number | null;
  /** Taker-buy share of the forming 1-minute candle, 0–1. */
  flow: number | null;
  /** Share of the last few minutes where taker buy was at least 55%. Null until those candles exist. */
  flowN?: number | null;
  /** Top-of-book (bid size − ask size) / (bid + ask). Positive means more size on the bid. */
  book?: number | null;
  spreadBps?: number | null;
  /** Binance perp funding, percent per 8h. Null if the print did not arrive. */
  funding?: number | null;
  /** (mark − index) / index, in basis points. Positive means the perp is rich. */
  basisBps?: number | null;
  /** Open interest change over about an hour, in percent. */
  oi?: number | null;
  /** Global long/short account ratio. Above 1 means more long accounts. */
  ls?: number | null;
};
export type CrowdLeg = { score: number | null; confidence: number; posts: number; fresh: number | null; burst: number };
export const EMPTY_CROWD: CrowdLeg = { score: null, confidence: 0, posts: 0, fresh: null, burst: 0 };

export type HeatCell = {
  id: string;
  sym: string;
  name: string;
  m5: number | null;
  h1: number | null;
  h24: number | null;
  liq: number | null;
  vol: number | null;
  venue: 'gecko' | 'dex' | 'both';
  exec: VSymbol | null;
};

export type BookTape = {
  fear: number | null;
  legs: Partial<Record<TapeKey, TapeLeg>>;
  crowd?: Partial<Record<TapeKey, CrowdLeg>>;
  /** GeckoTerminal price change on the Monad pool this asset actually trades, in percent. */
  monad?: Partial<Record<VSymbol, { m5: number | null; m15: number | null; h1: number | null }>>;
  /** Broader Monad pool board. Most rows are watch-only. `exec` is set only for a pool this desk can swap. */
  market?: HeatCell[];
};
export type BookInput = {
  now: number;
  candles: Partial<Record<VSymbol, Candle[]>>;
  x: Partial<Record<TapeKey, { score: number; confidence: number } | null>>;
  tape: BookTape | null;
};

export type Offer = {
  id: string;
  symbol: VSymbol;
  play: string;
  name: string;
  family: 'tape' | 'trend' | 'dip' | 'x' | 'fear' | 'relative' | 'crowd' | 'pulse' | 'heat';
  holdH: number;
  lossPct: number;
  targetPct: number;
  score: number;
  pass: boolean;
  why: string;
  thin: boolean;
  /** The one card for this asset. Templates stay in the book either way. */
  focus: boolean;
  conviction: number;
  agrees: number;
  /** Passing template whose Monad pool is not red. Focus cards are always aligned when they pass. */
  aligned: boolean;
};

type Feat = {
  symbol: VSymbol;
  r1: number; r4: number; r24: number; r168: number;
  lastBar: number; twoGreen: boolean; nearHigh: boolean; higherLows: boolean;
  vol: number; ext: number;
  m1: number | null; m5: number | null; m15: number | null; h1: number | null; h24: number | null;
  s15: number | null; flow: number | null;
  flowN: number | null; book: number | null; spreadBps: number | null; funding: number | null;
  basisBps: number | null; oi: number | null; ls: number | null;
  mon5: number | null; mon15: number | null; monH1: number | null;
  x: number | null; xConf: number;
  crowd: number | null; crowdConf: number; crowdFresh: number | null; crowdBurst: number;
  fear: number | null; rel4: number;
  hours: number;
  /** Share of liquid Monad pools green on 1h. Null until the board has at least 8. */
  breadth: number | null;
  /** How many of those pools printed m5 above +1.5%. */
  hot: number;
  nBoard: number;
  /** 75th percentile of board 1h moves, in percent. */
  tail: number | null;
  /** Median 5m move of the liquid board, percent. */
  med5: number | null;
};

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const tanh = (x: number) => Math.tanh(x);
const r2 = (x: number | null) => x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`;
const needTape = 'Fast tape has not arrived, so this one waits.';
const needCrowd = 'Stocktwits score has not arrived (or the sample is under 4 posts), so this one waits.';
const needX = 'No fresh X score for this asset.';

/** Coinbase 1-minute candles [time, low, high, open, close, volume]. tickerPx is the last trade. open24 is the 24h stats open. */
export function packFast(rows: unknown, tickerPx?: number | null, open24?: number | null): TapeLeg {
  const empty: TapeLeg = { px: null, m1: null, m5: null, m15: null, h1: null, h24: null, s15: null, flow: null };
  const xs = Array.isArray(rows)
    ? rows.filter((r): r is number[] => Array.isArray(r) && r.length >= 5 && Number.isFinite(+r[0]) && Number.isFinite(+r[4]) && +r[4] > 0).sort((a, b) => +b[0] - +a[0])
    : [];
  const c = (i: number) => +xs[Math.min(i, xs.length - 1)][4];
  const px = tickerPx && tickerPx > 0 ? tickerPx : xs.length ? c(0) : null;
  if (px == null || !Number.isFinite(px)) return empty;
  const pct = (back: number) => xs.length > back && c(back) > 0 ? ((px - c(back)) / c(back)) * 100 : null;
  const h24 = open24 && open24 > 0 ? ((px - open24) / open24) * 100 : null;
  return { px, m1: pct(1), m5: pct(5), m15: pct(15), h1: pct(60), h24, s15: null, flow: null };
}

export type Twit = { body: string; tag: 'Bullish' | 'Bearish' | null; at: string; user: string };
const BAIT = /\b(giveaway|airdrop|dm me|signals? group|1000x|join my telegram)\b/i;

/** Stocktwits stream → one score. A Bullish/Bearish tag is used as-is. Untagged text uses the public lexicon and is ignored when it hits nothing. Under 4 scored posts returns a blank score. */
export function scoreTwits(rows: Twit[], nowMs: number): CrowdLeg {
  const seen = new Map<string, number>();
  let w = 0, s = 0, n = 0, freshW = 0, burst = 0;
  for (const row of rows) {
    if (!row.body || BAIT.test(row.body)) continue;
    const who = row.user.toLowerCase();
    const used = seen.get(who) ?? 0;
    if (used >= 2) continue;
    seen.set(who, used + 1);
    let pol = 0, wt = 1;
    if (row.tag === 'Bullish') pol = 1;
    else if (row.tag === 'Bearish') pol = -1;
    else {
      const lex = polarity(row.body);
      if (!lex.hits) continue;
      pol = lex.score; wt = 0.5;
    }
    const t = Date.parse(row.at);
    const ageMin = Number.isFinite(t) ? (nowMs - t) / 60000 : 999;
    const rec = ageMin < 15 ? 3 : ageMin < 60 ? 2 : ageMin < 360 ? 1 : 0.35;
    const ww = wt * rec;
    w += ww; s += ww * pol; n++;
    if (ageMin < 15) { freshW += ww; burst++; }
  }
  if (n < 4 || w <= 0) return { score: null, confidence: 0, posts: n, fresh: n ? freshW / w : null, burst };
  return {
    score: +(s / w).toFixed(4),
    confidence: +Math.min(1, n / 12).toFixed(3),
    posts: n,
    fresh: +((freshW / w)).toFixed(3),
    burst,
  };
}

function pctBack(closes: number[], h: number): number {
  const n = closes.length - 1;
  if (n < h || closes[n - h] <= 0) return 0;
  return (closes[n] / closes[n - h] - 1) * 100;
}

function boardOf(tape: BookTape | null): { breadth: number | null; hot: number; n: number; tail: number | null; med5: number | null } {
  const cells = (tape?.market ?? []).filter(c => (c.liq ?? 0) >= 5_000 || (c.vol ?? 0) >= 1_000);
  const n = cells.length;
  const hot = cells.filter(c => (c.m5 ?? 0) > 1.5).length;
  const m5s = cells.map(c => c.m5).filter((x): x is number => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  const med5 = m5s.length ? m5s[Math.floor(m5s.length / 2)] : null;
  if (n < 8) return { breadth: null, hot, n, tail: null, med5 };
  const up = cells.filter(c => (c.h1 ?? 0) > 0).length / n;
  const hs = cells.map(c => c.h1).filter((x): x is number => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  const tail = hs.length ? hs[Math.min(hs.length - 1, Math.floor(hs.length * 0.75))] : null;
  return { breadth: up, hot, n, tail, med5 };
}

function features(symbol: VSymbol, cs: Candle[] | undefined, tape: BookTape | null, x: BookInput['x'], rel4: number): Feat {
  const rows = (cs ?? []).filter(c => c.length >= 5 && c[4] > 0);
  const closes = rows.map(c => c[4]);
  const n = closes.length - 1;
  const key = TAPE_OF[symbol];
  const leg = tape?.legs?.[key];
  const sen = x?.[key] ?? null;
  const crowd = tape?.crowd?.[key];
  let vol = 0;
  if (n >= 24) {
    const rets = closes.slice(-25).slice(1).map((p, i) => Math.log(p / closes[n - 24 + i]));
    const m = rets.reduce((a, b) => a + b, 0) / rets.length;
    vol = Math.sqrt(rets.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, rets.length - 1)) * Math.sqrt(24) * 100;
  }
  const sma = n >= 24 ? closes.slice(-24).reduce((a, b) => a + b, 0) / 24 : closes[n] || 1;
  const last = n >= 1 ? (closes[n] / closes[n - 1] - 1) * 100 : 0;
  const prev = n >= 2 ? (closes[n - 1] / closes[n - 2] - 1) * 100 : 0;
  const hi = n >= 6 ? Math.max(...closes.slice(n - 6, n)) : closes[n] || 0;
  const lows = rows.map(c => c[3]);
  const pool = tape?.monad?.[symbol];
  const board = boardOf(tape);
  return {
    symbol, hours: rows.length,
    r1: pctBack(closes, 1), r4: pctBack(closes, 4), r24: pctBack(closes, 24), r168: pctBack(closes, 168),
    lastBar: last, twoGreen: last > 0 && prev > 0,
    nearHigh: n >= 6 && closes[n] >= hi * 0.998,
    higherLows: lows.length >= 3 && lows[n] > lows[n - 1] && lows[n - 1] > lows[n - 2],
    vol, ext: n >= 0 && sma > 0 && Number.isFinite(closes[n]) ? (closes[n] / sma - 1) * 100 : 0,
    m1: leg?.m1 ?? null, m5: leg?.m5 ?? null, m15: leg?.m15 ?? null, h1: leg?.h1 ?? null, h24: leg?.h24 ?? null,
    s15: leg?.s15 ?? null, flow: leg?.flow ?? null,
    flowN: leg?.flowN ?? null, book: leg?.book ?? null, spreadBps: leg?.spreadBps ?? null, funding: leg?.funding ?? null,
    basisBps: leg?.basisBps ?? null, oi: leg?.oi ?? null, ls: leg?.ls ?? null,
    mon5: pool?.m5 ?? null, mon15: pool?.m15 ?? null, monH1: pool?.h1 ?? null,
    x: sen ? sen.score : null, xConf: sen?.confidence ?? 0,
    crowd: crowd?.score ?? null, crowdConf: crowd?.confidence ?? 0, crowdFresh: crowd?.fresh ?? null, crowdBurst: crowd?.burst ?? 0,
    fear: tape?.fear ?? null, rel4,
    breadth: board.breadth, hot: board.hot, nBoard: board.n, tail: board.tail, med5: board.med5,
  };
}

type Hit = { score: number; pass: boolean; why: string };
type Spec = {
  id: string; name: string; family: Offer['family']; holdH: number; lossPct: number; targetPct: number;
  run: (f: Feat) => Hit;
};
const no = (why: string): Hit => ({ score: 0, pass: false, why });
const yes = (score: number, pass: boolean, why: string): Hit => ({ score, pass, why });

type TapeField = 'm1' | 'm5' | 'm15' | 'h1' | 'h24';
const TAPE_LABEL: Record<TapeField, string> = { m1: '1m', m5: '5m', m15: '15m', h1: '1h USD', h24: '24h USD' };
const tapeImp = (field: TapeField, bar: number): Spec => ({
  id: `${field}-${String(bar).replace('.', '')}`,
  name: `${TAPE_LABEL[field]} above +${bar}%`,
  family: 'tape',
  holdH: field === 'm1' ? 0.5 : field === 'm5' ? 1 : field === 'm15' ? 2 : field === 'h1' ? 4 : 12,
  lossPct: field === 'h24' ? 5 : field === 'h1' ? 3.5 : 2.5,
  targetPct: field === 'h24' ? 8 : field === 'h1' ? 6 : 4,
  run: f => {
    const v = f[field];
    if (v == null) return no(needTape);
    return yes(tanh(v / (bar * 2)), v > bar, `${TAPE_LABEL[field]} ${r2(v)} (bar +${bar}%).`);
  },
});
const TAPE_IMP: Spec[] = (['m1', 'm5', 'm15', 'h1', 'h24'] as TapeField[]).flatMap(field => [0.02, 0.05, 0.1, 0.25].map(b => tapeImp(field, b)));

type ChainField = 'r1' | 'r4' | 'r24' | 'r168';
const CHAIN_LABEL: Record<ChainField, string> = { r1: 'Monad 1h', r4: 'Monad 4h', r24: 'Monad 24h', r168: 'Monad 7d' };
const CHAIN_HOURS: Record<ChainField, number> = { r1: 2, r4: 6, r24: 26, r168: 170 };
const chainImp = (field: ChainField, bar: number): Spec => ({
  id: `${field}-${String(bar).replace('.', '')}`,
  name: `${CHAIN_LABEL[field]} above +${bar}%`,
  family: 'trend',
  holdH: field === 'r1' ? 4 : field === 'r4' ? 8 : field === 'r24' ? 24 : 72,
  lossPct: field === 'r168' ? 8 : 5,
  targetPct: field === 'r168' ? 16 : 10,
  run: f => {
    if (f.hours <= CHAIN_HOURS[field]) return no('Not enough Monad hourly candles for this window.');
    const v = f[field];
    return yes(tanh(v / (bar * 2)), v > bar, `${CHAIN_LABEL[field]} ${r2(v)} (bar +${bar}%).`);
  },
});
const CHAIN_IMP: Spec[] = (['r1', 'r4', 'r24', 'r168'] as ChainField[]).flatMap(field => [0.15, 0.4, 0.8, 1.5].map(b => chainImp(field, b)));

const STACKS: Spec[] = [
  { id: 'stk-15', name: '1m and 5m stacked', family: 'tape', holdH: 1, lossPct: 2, targetPct: 3.5, run: f => f.m1 == null || f.m5 == null ? no(needTape) : yes(tanh((f.m1 + f.m5) / 0.15), f.m1 > 0.02 && f.m5 > 0.04, `1m ${r2(f.m1)}, 5m ${r2(f.m5)}.`) },
  { id: 'stk-hour', name: '5m, 15m and USD hour stacked', family: 'tape', holdH: 4, lossPct: 3, targetPct: 6, run: f => f.m5 == null || f.m15 == null || f.h1 == null ? no(needTape) : yes(tanh(f.h1 / 0.4), f.m5 > 0 && f.m15 > 0 && f.h1 > 0.05, `5m ${r2(f.m5)}, 15m ${r2(f.m15)}, 1h ${r2(f.h1)}.`) },
  { id: 'stk-day', name: 'Hour and day stacked', family: 'trend', holdH: 12, lossPct: 4, targetPct: 8, run: f => f.h1 == null || f.h24 == null ? no(needTape) : yes(tanh(f.h24 / 1.5), f.h1 > 0 && f.h24 > 0.4, `1h ${r2(f.h1)}, 24h ${r2(f.h24)}.`) },
  { id: 'stk-mon', name: 'Monad 1h and 4h stacked', family: 'trend', holdH: 8, lossPct: 4, targetPct: 8, run: f => f.hours <= 6 ? no('Not enough Monad hourly candles for this window.') : yes(tanh(f.r4 / 0.8), f.r1 > 0 && f.r4 > 0.2, `Monad 1h ${r2(f.r1)}, 4h ${r2(f.r4)}.`) },
  { id: 'stk-flow', name: '5m up and buyers in the minute', family: 'tape', holdH: 1, lossPct: 2, targetPct: 3.5, run: f => f.m5 == null || f.flow == null ? no(f.m5 == null ? needTape : 'The forming minute has no taker-buy print.') : yes(tanh((f.flow - 0.5) / 0.15), f.m5 > 0.04 && f.flow >= 0.58, `5m ${r2(f.m5)}, taker buy ${Math.round(f.flow * 100)}%.`) },
  { id: 'stk-pulse', name: '15s and 1m stacked', family: 'pulse', holdH: 0.5, lossPct: 1.4, targetPct: 2.4, run: f => f.s15 == null || f.m1 == null ? no(f.s15 == null ? 'No 15-second tape yet (it needs two trade prints).' : needTape) : yes(tanh(f.s15 / 0.08), f.s15 > 0.02 && f.m1 > 0, `15s ${r2(f.s15)}, 1m ${r2(f.m1)}.`) },
  { id: 'stk-x', name: 'Stacked tape with a positive X print', family: 'x', holdH: 4, lossPct: 3.5, targetPct: 7, run: f => { if (f.x == null) return no(needX); if (f.m5 == null || f.m15 == null) return no(needTape); return yes(tanh((f.x + 0.2) / 0.5), f.x > 0.05 && f.xConf >= 0.05 && f.m5 > 0 && f.m15 > 0, `X ${f.x.toFixed(2)}, 5m ${r2(f.m5)}, 15m ${r2(f.m15)}.`); } },
  { id: 'stk-crowd', name: 'Stacked 5m with Stocktwits', family: 'crowd', holdH: 3, lossPct: 3, targetPct: 6, run: f => { if (f.crowd == null) return no(needCrowd); if (f.m5 == null) return no(needTape); return yes(tanh(f.crowd / 0.4), f.crowd > 0.1 && f.crowdConf >= 0.2 && f.m5 > 0.03, `Stocktwits ${f.crowd.toFixed(2)}, 5m ${r2(f.m5)}.`); } },
];

const LEADS: Spec[] = [
  { id: 'lead-4', name: 'Leading the other major on 4h', family: 'relative', holdH: 8, lossPct: 4, targetPct: 8, run: f => f.hours <= 6 ? no('Not enough Monad hourly candles for this window.') : yes(tanh(f.rel4 / 0.5), f.rel4 > 0.25 && f.r4 > 0, `4h gap ${r2(f.rel4)}, Monad 4h ${r2(f.r4)}.`) },
  { id: 'lead-fast', name: 'Leading and the 5m agrees', family: 'relative', holdH: 4, lossPct: 3, targetPct: 6, run: f => f.m5 == null ? no(needTape) : yes(tanh(f.rel4 / 0.4), f.hours > 6 && f.rel4 > 0.1 && f.m5 > 0.03, `4h gap ${r2(f.rel4)}, 5m ${r2(f.m5)}.`) },
  { id: 'lead-day', name: 'Day is leading', family: 'relative', holdH: 12, lossPct: 5, targetPct: 9, run: f => f.hours <= 26 ? no('Not enough Monad hourly candles for this window.') : yes(tanh(f.r24 / 1.2), f.rel4 > 0 && f.r24 > 0.5, `4h gap ${r2(f.rel4)}, Monad 24h ${r2(f.r24)}.`) },
  { id: 'lead-soft', name: 'Small lead, hour not red', family: 'relative', holdH: 6, lossPct: 3, targetPct: 5, run: f => { const hour = f.h1 ?? f.r1; return yes(tanh(f.rel4 / 0.3), f.hours > 6 && f.rel4 > 0.05 && hour >= 0, `4h gap ${r2(f.rel4)}, hour ${r2(hour)}.`); } },
];

const DIPS: Spec[] = [
  { id: 'dip-4', name: 'Red 4h, green 5m', family: 'dip', holdH: 6, lossPct: 4, targetPct: 7, run: f => f.m5 == null ? no(needTape) : yes(0.34, f.hours > 6 && f.r4 < -0.4 && f.m5 > 0.04, `Monad 4h ${r2(f.r4)}, 5m ${r2(f.m5)}. High risk.`) },
  { id: 'dip-day', name: 'Red day, green hour', family: 'dip', holdH: 12, lossPct: 5, targetPct: 10, run: f => f.h1 == null ? no(needTape) : yes(0.36, f.hours > 26 && f.r24 < -1 && f.h1 > 0.05, `Monad 24h ${r2(f.r24)}, USD 1h ${r2(f.h1)}. High risk.`) },
  { id: 'dip-15', name: 'Red 15m, green 1m', family: 'dip', holdH: 2, lossPct: 2.5, targetPct: 4, run: f => f.m1 == null || f.m15 == null ? no(needTape) : yes(tanh(f.m1 / 0.08), f.m15 < -0.08 && f.m1 > 0.03, `15m ${r2(f.m15)}, 1m ${r2(f.m1)}. High risk.`) },
  { id: 'dip-ext', name: 'Stretched under the day, 5m turned', family: 'dip', holdH: 8, lossPct: 5, targetPct: 9, run: f => f.m5 == null ? no(needTape) : yes(0.32, f.hours > 26 && f.ext < -1.5 && f.m5 > 0, `Extension ${r2(f.ext)}, 5m ${r2(f.m5)}. High risk.`) },
  { id: 'dip-fear', name: 'Dip while the index is fearful', family: 'dip', holdH: 12, lossPct: 6, targetPct: 12, run: f => { if (f.fear == null) return no('Fear & Greed did not load.'); if (f.m5 == null) return no(needTape); return yes(0.38, f.fear <= 40 && f.r24 < 0 && f.m5 > 0.03 && f.hours > 26, `Index ${f.fear}, Monad 24h ${r2(f.r24)}, 5m ${r2(f.m5)}. High risk.`); } },
  { id: 'dip-pulse', name: 'Red 5m, 15s flipped green', family: 'dip', holdH: 0.5, lossPct: 1.5, targetPct: 2.5, run: f => f.m5 == null || f.s15 == null ? no(f.s15 == null ? 'No 15-second tape yet (it needs two trade prints).' : needTape) : yes(tanh(f.s15 / 0.08), f.m5 < -0.05 && f.s15 > 0.03, `5m ${r2(f.m5)}, 15s ${r2(f.s15)}. High risk.`) },
];

const STRUCT: Spec[] = [
  { id: 'st-high', name: 'Sitting on the 6h high', family: 'trend', holdH: 4, lossPct: 3, targetPct: 6, run: f => yes(0.34, f.hours > 8 && f.nearHigh && f.lastBar > 0, `At the 6h high, last Monad hour ${r2(f.lastBar)}.`) },
  { id: 'st-hl', name: 'Three higher lows', family: 'trend', holdH: 8, lossPct: 4, targetPct: 8, run: f => yes(0.32, f.higherLows && f.r4 > 0, `Higher lows, Monad 4h ${r2(f.r4)}.`) },
  { id: 'st-two', name: 'Two green Monad hours', family: 'trend', holdH: 6, lossPct: 3, targetPct: 6, run: f => yes(0.3, f.twoGreen, `Two green Monad hours, last ${r2(f.lastBar)}.`) },
  { id: 'st-vol', name: 'Quiet coil then a green hour', family: 'trend', holdH: 6, lossPct: 4, targetPct: 8, run: f => yes(0.33, f.vol > 0 && f.vol < 1.2 && f.r1 > 0.3 && f.hours > 26, `Daily vol ${r2(f.vol)}, Monad 1h ${r2(f.r1)}.`) },
  { id: 'st-ext', name: 'Not extended, trend up', family: 'trend', holdH: 12, lossPct: 4, targetPct: 8, run: f => yes(0.3, f.hours > 26 && f.r24 > 0.4 && f.ext < 2 && f.ext > -0.5, `Monad 24h ${r2(f.r24)}, extension ${r2(f.ext)}.`) },
  { id: 'st-break', name: 'Near high and 15m pushing', family: 'tape', holdH: 3, lossPct: 2.5, targetPct: 5, run: f => f.m15 == null ? no(needTape) : yes(tanh(f.m15 / 0.3), f.nearHigh && f.m15 > 0.05, `At the 6h high, 15m ${r2(f.m15)}.`) },
  { id: 'st-hl-m', name: 'Higher lows and Monad hour green', family: 'trend', holdH: 8, lossPct: 4, targetPct: 7, run: f => yes(0.32, f.higherLows && f.r1 > 0, `Higher lows, Monad 1h ${r2(f.r1)}.`) },
  { id: 'st-day-high', name: 'Day green and near the high', family: 'trend', holdH: 12, lossPct: 4, targetPct: 8, run: f => yes(0.34, f.hours > 26 && f.r24 > 0 && f.nearHigh, `Monad 24h ${r2(f.r24)}, near the 6h high.`) },
];

const RELS: Spec[] = [
  { id: 'rel-catch', name: 'Lagging 4h, Monad hour turning', family: 'relative', holdH: 6, lossPct: 4, targetPct: 7, run: f => yes(0.33, f.hours > 6 && f.rel4 < -0.3 && f.r1 > 0.1, `Lagging 4h by ${r2(f.rel4)}, Monad 1h ${r2(f.r1)}. High risk.`) },
  { id: 'rel-lag5', name: 'Lagging, USD 5m already up', family: 'relative', holdH: 4, lossPct: 3, targetPct: 6, run: f => f.m5 == null ? no(needTape) : yes(0.32, f.hours > 6 && f.rel4 < -0.15 && f.m5 > 0.05, `4h gap ${r2(f.rel4)}, 5m ${r2(f.m5)}. High risk.`) },
  { id: 'rel-lead15', name: 'Lead confirmed by 15m', family: 'relative', holdH: 4, lossPct: 3, targetPct: 6, run: f => f.m15 == null ? no(needTape) : yes(tanh(f.rel4 / 0.4), f.rel4 > 0.12 && f.m15 > 0, `4h gap ${r2(f.rel4)}, 15m ${r2(f.m15)}.`) },
  { id: 'rel-w', name: 'Week leading and not extended', family: 'relative', holdH: 24, lossPct: 6, targetPct: 12, run: f => yes(tanh(f.r168 / 3), f.hours > 170 && f.r168 > 1 && f.rel4 > 0 && f.ext < 4, `Monad 7d ${r2(f.r168)}, extension ${r2(f.ext)}.`) },
  { id: 'rel-flip', name: 'Was lagging, 1m flipped', family: 'relative', holdH: 1, lossPct: 2, targetPct: 3.5, run: f => f.m1 == null ? no(needTape) : yes(tanh(f.m1 / 0.08), f.hours > 6 && f.rel4 < 0 && f.m1 > 0.04, `4h gap ${r2(f.rel4)}, 1m ${r2(f.m1)}. High risk.`) },
  { id: 'rel-both', name: 'Leading on 4h and green on the day', family: 'relative', holdH: 12, lossPct: 4, targetPct: 8, run: f => yes(tanh(f.rel4 / 0.5), f.hours > 26 && f.rel4 > 0.1 && f.r24 > 0, `4h gap ${r2(f.rel4)}, Monad 24h ${r2(f.r24)}.`) },
];

const greed = (bar: number): Spec => ({
  id: `greed-${bar}`, name: `Greed index ${bar}+ , hour green`, family: 'fear', holdH: 6, lossPct: 4, targetPct: 8,
  run: f => {
    const hour = (f.h1 ?? f.r1) > 0;
    if (f.fear == null) return no('Fear & Greed did not load.');
    return yes(0.34, f.fear >= bar && hour && f.hours > 6, `Index ${f.fear} (greed at ${bar} or above), hour green. Chasing. High risk.`);
  },
});
const fear = (bar: number): Spec => ({
  id: `fear-${bar}`, name: `Fear ${bar} or below, day red, hour turning`, family: 'fear', holdH: 12, lossPct: 6, targetPct: 12,
  run: f => {
    const hour = (f.h1 ?? f.r1) > 0;
    if (f.fear == null) return no('Fear & Greed did not load.');
    return yes(0.36, f.fear <= bar && f.r24 < 0 && f.hours > 26 && hour, `Index ${f.fear} (fear at ${bar} or below), day still red, hour turning. High risk.`);
  },
});
const FEARS: Spec[] = [60, 70, 80].map(greed).concat([40, 30, 20].map(fear));

function crowdReady(f: Feat, conf: number): string | null {
  if (f.crowd == null) return needCrowd;
  if (f.crowdConf < conf) return `Stocktwits confidence ${f.crowdConf.toFixed(2)} is under ${conf.toFixed(2)}.`;
  return null;
}
const CROWD: Spec[] = [
  { id: 'c-surge', name: 'Social surge with price', family: 'crowd', holdH: 2, lossPct: 3, targetPct: 5, run: f => { const w = crowdReady(f, 0.25); if (w && f.crowd == null) return no(w); const tape = (f.m1 != null && f.m1 > 0) || (f.m5 != null && f.m5 > 0); const ok = !w && f.crowd! > 0.15 && (f.crowdFresh ?? 0) > 0.35 && f.crowdBurst >= 2 && tape; return yes(tanh((f.crowd ?? 0) / 0.4), ok, w ?? `Stocktwits ${f.crowd!.toFixed(2)} × conf ${f.crowdConf.toFixed(2)}, ${Math.round((f.crowdFresh ?? 0) * 100)}% of the weight is under 15 minutes (${f.crowdBurst} posts).`); } },
  { id: 'c-hot', name: 'Social heat, hour not down', family: 'crowd', holdH: 6, lossPct: 4, targetPct: 8, run: f => { const w = crowdReady(f, 0.3); if (f.crowd == null) return no(needCrowd); const ok = !w && f.crowd > 0.25 && (f.h1 == null || f.h1 >= 0) && (f.crowdFresh ?? 0) > 0.2; return yes(tanh(f.crowd / 0.5), ok, w ?? `Stocktwits ${f.crowd.toFixed(2)}, hour ${r2(f.h1)}.`); } },
  { id: 'c-strong', name: 'Strong social print', family: 'crowd', holdH: 4, lossPct: 4, targetPct: 8, run: f => { const w = crowdReady(f, 0.4); if (f.crowd == null) return no(needCrowd); return yes(tanh(f.crowd / 0.45), !w && f.crowd > 0.4 && f.crowdBurst >= 3, w ?? `Stocktwits ${f.crowd.toFixed(2)} × conf ${f.crowdConf.toFixed(2)}, ${f.crowdBurst} posts in 15 minutes.`); } },
  { id: 'c-flat', name: 'Social carries a flat 5m', family: 'crowd', holdH: 3, lossPct: 3, targetPct: 6, run: f => { if (f.crowd == null) return no(needCrowd); if (f.m5 == null) return no(needTape); const ok = f.crowd > 0.2 && f.crowdConf >= 0.25 && Math.abs(f.m5) < 0.08 && (f.crowdFresh ?? 0) > 0.25; return yes(tanh(f.crowd / 0.45), ok, `Stocktwits ${f.crowd.toFixed(2)} while 5m is flat (${r2(f.m5)}).`); } },
  { id: 'c-agree', name: 'Stocktwits and X agree', family: 'crowd', holdH: 6, lossPct: 4, targetPct: 8, run: f => { if (f.crowd == null) return no(needCrowd); if (f.x == null) return no(needX); const ok = f.crowd > 0.1 && f.x > 0.08 && f.crowdConf >= 0.2 && f.xConf >= 0.05 && (f.m5 == null || f.m5 >= 0); return yes(tanh((f.crowd + f.x) / 0.6), ok, `Stocktwits ${f.crowd.toFixed(2)}, X ${f.x.toFixed(2)}.`); } },
  { id: 'c-bounce', name: 'Social washout turning', family: 'crowd', holdH: 6, lossPct: 6, targetPct: 10, run: f => { if (f.crowd == null) return no(needCrowd); if (f.m1 == null) return no(needTape); const ok = f.crowd < -0.15 && f.crowdConf >= 0.2 && (f.crowdFresh ?? 0) > 0.3 && f.m1 > 0.03 && f.hours > 26 && f.r24 < 0; return yes(ok ? 0.36 : 0, ok, `Stocktwits ${f.crowd.toFixed(2)}, 1m ${r2(f.m1)}, Monad 24h ${r2(f.r24)}. High risk.`); } },
  { id: 'c-greed', name: 'Social plus greed', family: 'crowd', holdH: 6, lossPct: 5, targetPct: 9, run: f => { if (f.crowd == null) return no(needCrowd); if (f.fear == null) return no('Fear & Greed did not load.'); if (f.m5 == null) return no(needTape); const ok = f.crowd > 0.1 && f.crowdConf >= 0.2 && f.fear >= 65 && f.m5 > 0; return yes(0.32, ok, `Stocktwits ${f.crowd.toFixed(2)}, index ${f.fear}, 5m ${r2(f.m5)}. Chasing. High risk.`); } },
  { id: 'c-align', name: 'Fresh posts and a 1m push', family: 'crowd', holdH: 1, lossPct: 2, targetPct: 3.5, run: f => { if (f.crowd == null) return no(needCrowd); if (f.m1 == null || f.m5 == null) return no(needTape); const ok = f.crowd > 0 && f.crowdConf >= 0.2 && f.crowdBurst >= 2 && f.m1 > 0.04 && f.m5 > 0.06; return yes(tanh(f.m1 / 0.1), ok, `1m ${r2(f.m1)}, 5m ${r2(f.m5)}, Stocktwits ${f.crowd.toFixed(2)} with ${f.crowdBurst} posts in 15 minutes.`); } },
];

const XS: Spec[] = [
  { id: 'x-tape', name: 'X with the 5m', family: 'x', holdH: 4, lossPct: 4, targetPct: 8, run: f => { if (f.x == null) return no(needX); const tape = (f.m5 != null && f.m5 > 0) || (f.m1 != null && f.m1 > 0); return yes(tanh((f.x * Math.max(f.xConf, 0.05)) / 0.2), f.x > 0.08 && f.xConf >= 0.05 && tape, `X ${f.x.toFixed(2)} × confidence ${f.xConf.toFixed(2)}, 5m ${r2(f.m5)}.`); } },
  { id: 'x-hour', name: 'X, hour not down', family: 'x', holdH: 8, lossPct: 5, targetPct: 10, run: f => { if (f.x == null) return no(needX); const hour = (f.h1 ?? f.r1) >= 0; return yes(tanh(f.x / 0.35), f.x > 0.15 && f.xConf >= 0.08 && hour, `X ${f.x.toFixed(2)} × ${f.xConf.toFixed(2)}, hour ${r2(f.h1 ?? f.r1)}.`); } },
  { id: 'x-strong', name: 'Strong X print', family: 'x', holdH: 6, lossPct: 5, targetPct: 10, run: f => f.x == null ? no(needX) : yes(tanh(f.x / 0.4), f.x > 0.25 && f.xConf >= 0.1, `X ${f.x.toFixed(2)} × confidence ${f.xConf.toFixed(2)}.`) },
  { id: 'x-flat', name: 'X carries a flat hour', family: 'x', holdH: 6, lossPct: 4, targetPct: 8, run: f => { if (f.x == null) return no(needX); const hour = f.h1 ?? f.r1; return yes(tanh(f.x / 0.4), f.x > 0.18 && f.xConf >= 0.08 && Math.abs(hour) < 0.35, `X ${f.x.toFixed(2)} while the hour is flat (${r2(hour)}).`); } },
  { id: 'x-fast', name: 'X plus a 1m push', family: 'x', holdH: 1, lossPct: 2, targetPct: 4, run: f => { if (f.x == null) return no(needX); if (f.m1 == null || f.m5 == null) return no(needTape); return yes(tanh(f.m1 / 0.08), f.x > 0.1 && f.xConf >= 0.05 && f.m1 > 0.03 && f.m5 > 0, `X ${f.x.toFixed(2)}, 1m ${r2(f.m1)}, 5m ${r2(f.m5)}.`); } },
  { id: 'x-greed', name: 'X in a greed regime', family: 'x', holdH: 6, lossPct: 5, targetPct: 9, run: f => { if (f.x == null) return no(needX); if (f.fear == null) return no('Fear & Greed did not load.'); const hour = (f.h1 ?? f.r1) > 0; return yes(0.3, f.x > 0 && f.xConf >= 0.05 && f.fear >= 70 && hour, `X ${f.x.toFixed(2)}, index ${f.fear}. Chasing. High risk.`); } },
];

const EXTRA: Spec[] = [
  { id: 'brk-high', name: 'High break with a 1m push', family: 'tape', holdH: 2, lossPct: 2.5, targetPct: 5, run: f => f.m1 == null ? no(needTape) : yes(0.4, f.hours > 8 && f.nearHigh && f.m1 > 0.02, `At the 6h high and 1m ${r2(f.m1)}.`) },
  { id: 'hl-tape', name: 'Higher lows and a green 5m', family: 'trend', holdH: 8, lossPct: 4, targetPct: 8, run: f => f.m5 == null ? no(needTape) : yes(0.38, f.higherLows && f.m5 > 0, `Higher lows, 5m ${r2(f.m5)}.`) },
  { id: 'two-tape', name: 'Two green hours and a green 5m', family: 'trend', holdH: 6, lossPct: 3, targetPct: 6, run: f => f.m5 == null ? no(needTape) : yes(0.36, f.twoGreen && f.m5 > 0, `Two green Monad hours, 5m ${r2(f.m5)}.`) },
  { id: 'vol50', name: 'Volatility break 0.50×', family: 'trend', holdH: 6, lossPct: 6, targetPct: 11, run: f => { const bar = 0.5 * f.vol; const ok = f.vol > 0.4 && f.r1 > bar; return yes(ok ? 0.4 : 0, ok, `1h ${r2(f.r1)} vs 0.50× daily vol (${r2(bar)}).`); } },
  { id: 'vol80', name: 'Volatility break 0.80×', family: 'trend', holdH: 4, lossPct: 7, targetPct: 12, run: f => { const bar = 0.8 * f.vol; const ok = f.vol > 0.5 && f.r1 > bar; return yes(ok ? 0.45 : 0, ok, `1h ${r2(f.r1)} vs 0.80× daily vol (${r2(bar)}).`); } },
  { id: 'dip-week', name: 'Red week, green day, green 5m', family: 'dip', holdH: 12, lossPct: 6, targetPct: 12, run: f => f.m5 == null ? no(needTape) : yes(0.34, f.hours > 170 && f.r168 < -1 && f.r24 > 0 && f.m5 > 0, `7d ${r2(f.r168)}, 24h ${r2(f.r24)}, 5m ${r2(f.m5)}. High risk.`) },
  { id: 'grd-fast', name: 'Greed and a 1m push', family: 'fear', holdH: 2, lossPct: 3, targetPct: 5, run: f => { if (f.fear == null) return no('Fear & Greed did not load.'); if (f.m1 == null) return no(needTape); return yes(0.3, f.fear >= 55 && f.m1 > 0.02, `Index ${f.fear}, 1m ${r2(f.m1)}. Chasing. High risk.`); } },
  { id: 'fea-fast', name: 'Fear, 4h red, 5m turned', family: 'fear', holdH: 8, lossPct: 6, targetPct: 11, run: f => { if (f.fear == null) return no('Fear & Greed did not load.'); if (f.m5 == null) return no(needTape); return yes(0.34, f.fear <= 45 && f.hours > 6 && f.r4 < 0 && f.m5 > 0, `Index ${f.fear}, Monad 4h ${r2(f.r4)}, 5m ${r2(f.m5)}. High risk.`); } },
  { id: 'c-day', name: 'Social bid on a green day', family: 'crowd', holdH: 12, lossPct: 5, targetPct: 9, run: f => { if (f.crowd == null) return no(needCrowd); if (f.h24 == null) return no(needTape); const ok = f.crowd > 0 && f.crowdConf >= 0.25 && f.h24 > 0.5 && (f.m15 == null || f.m15 > 0); return yes(tanh(f.h24 / 2), ok, `24h ${r2(f.h24)}, Stocktwits ${f.crowd.toFixed(2)}.`); } },
  { id: 'catch15', name: '15m catch-up', family: 'relative', holdH: 4, lossPct: 3, targetPct: 6, run: f => f.m15 == null ? no(needTape) : yes(0.33, f.hours > 6 && f.rel4 < -0.15 && f.m15 > 0.05, `Lagging 4h by ${r2(f.rel4)}, 15m ${r2(f.m15)}. High risk.`) },
  { id: 'lead-h', name: 'Lead and a green USD hour', family: 'relative', holdH: 8, lossPct: 4, targetPct: 8, run: f => f.h1 == null ? no(needTape) : yes(tanh(f.rel4 / 0.5), f.hours > 6 && f.rel4 > 0.15 && f.h1 > 0, `4h gap ${r2(f.rel4)}, USD 1h ${r2(f.h1)}.`) },
  { id: 'scalp', name: '1m, 5m and 15m aligned', family: 'tape', holdH: 0.5, lossPct: 1.5, targetPct: 2.5, run: f => f.m1 == null || f.m5 == null || f.m15 == null ? no(needTape) : yes(tanh(f.m1 / 0.06), f.m1 > 0.02 && f.m5 > 0 && f.m15 > 0, `1m ${r2(f.m1)}, 5m ${r2(f.m5)}, 15m ${r2(f.m15)}.`) },
];

const needPulse = 'No 15-second tape yet (it needs two trade prints).';
const needFlow = 'The forming minute has no taker-buy print.';
const needMon = 'The Monad pool tape has not arrived.';
const pulse = (bar: number): Spec => ({
  id: `s15-${String(bar).replace('.', '')}`, name: `15s pulse +${bar}%`, family: 'pulse', holdH: 0.25, lossPct: 1.2, targetPct: 2.2,
  run: f => f.s15 == null ? no(needPulse) : yes(tanh(f.s15 / (bar * 2)), f.s15 > bar, `Last ~15s ${r2(f.s15)} (bar +${bar}%). A few seconds, not a forecast.`),
});
const flow = (bar: number): Spec => ({
  id: `flow-${Math.round(bar * 100)}`, name: `Taker buy ${Math.round(bar * 100)}%`, family: 'pulse', holdH: 0.5, lossPct: 1.5, targetPct: 2.8,
  run: f => {
    if (f.flow == null) return no(needFlow);
    const up = f.m1 == null || f.m1 > -0.02;
    return yes(tanh((f.flow - 0.5) / 0.15), f.flow >= bar && up, `Buyers took ${Math.round(f.flow * 100)}% of the forming minute (bar ${Math.round(bar * 100)}%), 1m ${r2(f.m1)}.`);
  },
});
const PULSE: Spec[] = [
  ...[0.02, 0.05, 0.1, 0.2].map(pulse),
  ...[0.58, 0.65, 0.72].map(flow),
  { id: 'pulse-a', name: '15s and taker-buy together', family: 'pulse', holdH: 0.25, lossPct: 1.2, targetPct: 2.4, run: f => f.s15 == null || f.flow == null ? no(f.s15 == null ? needPulse : needFlow) : yes(tanh(f.s15 / 0.08), f.s15 > 0.02 && f.flow >= 0.6, `15s ${r2(f.s15)}, taker buy ${Math.round(f.flow * 100)}%.`) },
  { id: 'pulse-b', name: 'Stronger 15s with buyers', family: 'pulse', holdH: 0.25, lossPct: 1.4, targetPct: 2.6, run: f => f.s15 == null || f.flow == null ? no(f.s15 == null ? needPulse : needFlow) : yes(tanh(f.s15 / 0.1), f.s15 > 0.05 && f.flow >= 0.55, `15s ${r2(f.s15)}, taker buy ${Math.round(f.flow * 100)}%.`) },
  { id: 'mon15-005', name: 'Monad pool 15m +0.05%', family: 'pulse', holdH: 1, lossPct: 2, targetPct: 3.5, run: f => f.mon15 == null ? no(needMon) : yes(tanh(f.mon15 / 0.2), f.mon15 > 0.05, `Monad pool 15m ${r2(f.mon15)} (the venue, not the USD print).`) },
  { id: 'mon15-015', name: 'Monad pool 15m +0.15%', family: 'pulse', holdH: 1.5, lossPct: 2.5, targetPct: 4.5, run: f => f.mon15 == null ? no(needMon) : yes(tanh(f.mon15 / 0.4), f.mon15 > 0.15, `Monad pool 15m ${r2(f.mon15)}.`) },
  { id: 'mon15-035', name: 'Monad pool 15m +0.35%', family: 'pulse', holdH: 2, lossPct: 3, targetPct: 6, run: f => f.mon15 == null ? no(needMon) : yes(tanh(f.mon15 / 0.6), f.mon15 > 0.35, `Monad pool 15m ${r2(f.mon15)}. High risk.`) },
  { id: 'monh-008', name: 'Monad pool hour +0.08%', family: 'pulse', holdH: 4, lossPct: 3, targetPct: 6, run: f => f.monH1 == null ? no(needMon) : yes(tanh(f.monH1 / 0.4), f.monH1 > 0.08, `Monad pool 1h ${r2(f.monH1)}.`) },
  { id: 'monh-02', name: 'Monad pool hour +0.20%', family: 'pulse', holdH: 4, lossPct: 3.5, targetPct: 7, run: f => f.monH1 == null ? no(needMon) : yes(tanh(f.monH1 / 0.6), f.monH1 > 0.2, `Monad pool 1h ${r2(f.monH1)}.`) },
  { id: 'monh-05', name: 'Monad pool hour +0.50%', family: 'pulse', holdH: 6, lossPct: 4, targetPct: 8, run: f => f.monH1 == null ? no(needMon) : yes(tanh(f.monH1 / 0.8), f.monH1 > 0.5, `Monad pool 1h ${r2(f.monH1)}. High risk.`) },
  { id: 'mon-usd', name: 'Monad 15m and USD 5m agree', family: 'pulse', holdH: 2, lossPct: 2.5, targetPct: 5, run: f => f.mon15 == null || f.m5 == null ? no(f.mon15 == null ? needMon : needTape) : yes(tanh((f.mon15 + f.m5) / 0.4), f.mon15 > 0 && f.m5 > 0, `Monad 15m ${r2(f.mon15)}, USD 5m ${r2(f.m5)}.`) },
  { id: 'venue-pulse', name: 'Pool hour and a 15s push', family: 'pulse', holdH: 1, lossPct: 2, targetPct: 4, run: f => f.monH1 == null || f.s15 == null ? no(f.s15 == null ? needPulse : needMon) : yes(tanh(f.s15 / 0.08), f.monH1 > 0.1 && f.s15 > 0, `Monad 1h ${r2(f.monH1)}, 15s ${r2(f.s15)}.`) },
];

const tapeUp = (f: Feat) => (f.m5 != null && f.m5 > 0) || (f.mon5 != null && f.mon5 > 0) || (f.s15 != null && f.s15 > 0);
const needBoard = 'Monad board is thin or has not arrived.';
const HEAT: Spec[] = [
  { id: 'heat-60', name: 'Board 60% green, this tape up', family: 'heat', holdH: 2, lossPct: 3, targetPct: 6, run: f => { if (f.breadth == null) return no(needBoard); if (!tapeUp(f) && f.m5 == null && f.mon5 == null && f.s15 == null) return no(needTape); const ok = f.breadth >= 0.6 && tapeUp(f); return yes(tanh(f.breadth), ok, `${Math.round(f.breadth * 100)}% of ${f.nBoard} liquid Monad pools are green on 1h. This tape ${tapeUp(f) ? 'is up' : 'is not'}. High risk.`); } },
  { id: 'heat-75', name: 'Board 75% green, this tape up', family: 'heat', holdH: 2, lossPct: 3.5, targetPct: 7, run: f => { if (f.breadth == null) return no(needBoard); if (!tapeUp(f) && f.m5 == null && f.mon5 == null && f.s15 == null) return no(needTape); const ok = f.breadth >= 0.75 && tapeUp(f); return yes(tanh(f.breadth / 0.9), ok, `${Math.round(f.breadth * 100)}% of ${f.nBoard} liquid Monad pools are green on 1h. High risk.`); } },
  { id: 'heat-burst', name: 'Three pools ripping, this tape up', family: 'heat', holdH: 1, lossPct: 2.5, targetPct: 5, run: f => { if (f.nBoard < 8) return no(needBoard); if (f.m5 == null && f.s15 == null) return no(needTape); const up = (f.m5 != null && f.m5 > 0) || (f.s15 != null && f.s15 > 0); return yes(tanh(f.hot / 6), f.hot >= 3 && up, `${f.hot} pools moved more than +1.5% in 5m. This tape ${r2(f.m5)}. High risk.`); } },
  { id: 'heat-tail', name: 'This pool in the strong 1h tail', family: 'heat', holdH: 4, lossPct: 3.5, targetPct: 7, run: f => { if (f.monH1 == null) return no(needMon); if (f.tail == null) return no(needBoard); const hour = f.h1 == null || f.h1 > -0.4; const ok = f.monH1 > 0 && f.monH1 >= f.tail && hour; return yes(tanh(f.monH1 / 1.5), ok, `This Monad pool 1h ${r2(f.monH1)} vs the board's strong tail ${r2(f.tail)}. High risk.`); } },
];

const SPECS: Spec[] = [...TAPE_IMP, ...CHAIN_IMP, ...STACKS, ...LEADS, ...DIPS, ...STRUCT, ...RELS, ...FEARS, ...CROWD, ...XS, ...EXTRA, ...PULSE, ...HEAT];
if (SPECS.length !== STRATEGIES) throw new Error(`velocity playbook is ${SPECS.length}, expected ${STRATEGIES}`);
if (new Set(SPECS.map(s => s.id)).size !== STRATEGIES) throw new Error('velocity play ids are not unique');

export function playbookCount(): number { return SPECS.length * 3; }

/** Live ones sort first, then a clean card, then templates that are not fighting the pool. Same inputs, same scores. */
export function buildBook(input: BookInput): Offer[] {
  const r4: Record<VSymbol, number> = { WETH: 0, WBTC: 0, cbBTC: 0, SOL: 0 };
  for (const s of VELOCITY_SYMBOLS) r4[s] = features(s, input.candles[s], null, {}, 0).r4;
  const rel = (s: VSymbol) => s === 'WETH' ? r4.WETH - r4.WBTC : s === 'SOL' ? r4.SOL - r4.WETH : r4.WBTC - r4.WETH;
  const out: Offer[] = [];
  const featOf = new Map<VSymbol, Feat>();
  const traded = VELOCITY_SYMBOLS.filter(s => s !== 'SOL');
  for (const symbol of traded) {
    const f = features(symbol, input.candles[symbol], input.tape, input.x, rel(symbol));
    featOf.set(symbol, f);
    const venueRed = (f.mon5 != null && f.mon5 < -0.05) || (f.mon15 != null && f.mon15 < -0.08);
    for (const spec of SPECS) {
      const hit = spec.run(f);
      out.push({
        id: `${symbol}-${spec.id}`, symbol, play: spec.id, name: spec.name, family: spec.family,
        holdH: spec.holdH, lossPct: spec.lossPct, targetPct: spec.targetPct,
        score: +clamp(hit.score, -1, 1).toFixed(3), pass: hit.pass,
        why: `${hit.why}${symbol === 'cbBTC' ? ' Same BTC tape as WBTC; WBTC is the one to sign if both pass.' : ''}`,
        thin: false, focus: false, conviction: 0, agrees: 0, aligned: hit.pass && !venueRed,
      });
    }
  }
  const calls = new Map<VSymbol, ReturnType<typeof decideFocus>>();
  const peerFor = (symbol: VSymbol) => symbol === 'WETH' ? featOf.get('WBTC') : symbol === 'SOL' ? featOf.get('WETH') : featOf.get('WETH');
  for (const symbol of traded) calls.set(symbol, decideFocus(toFocus(featOf.get(symbol)!, peerFor(symbol))));
  const btc = calls.get('WBTC')!;
  const cb = calls.get('cbBTC')!;
  if (btc.signal && cb.signal) calls.set('cbBTC', { ...cb, signal: false });
  for (const symbol of traded) {
    const d = calls.get(symbol)!;
    if (!d.signal) continue;
    const atOne = tradable(symbol, 1, 'MON', d.targetPct);
    out.push({
      id: `${symbol}-focus`, symbol, play: 'focus', name: d.name, family: d.family,
      holdH: d.holdH, lossPct: d.lossPct, targetPct: d.targetPct,
      score: d.conviction, pass: atOne,
      why: d.brief, thin: false, focus: true, conviction: d.conviction, agrees: d.agrees, aligned: true,
    });
  }
  out.sort((a, b) => Number(b.focus && b.pass) - Number(a.focus && a.pass) || Number(b.pass) - Number(a.pass) || Number(b.aligned) - Number(a.aligned) || b.conviction - a.conviction || b.score - a.score || a.id.localeCompare(b.id));
  return out;
}

function toFocus(f: Feat, peer?: Feat): FocusView {
  return {
    symbol: f.symbol, vol: f.vol, ext: f.ext, r4: f.r4,
    m1: f.m1, m5: f.m5, m15: f.m15, s15: f.s15, flow: f.flow,
    flowN: f.flowN, book: f.book, spreadBps: f.spreadBps, funding: f.funding,
    basisBps: f.basisBps, oi: f.oi, ls: f.ls,
    mon5: f.mon5, mon15: f.mon15, monH1: f.monH1,
    h1: f.h1, h24: f.h24,
    peer5: peer?.m5 ?? null, peer15: peer?.m15 ?? null,
    rel4: f.rel4, higherLows: f.higherLows, twoGreen: f.twoGreen, nearHigh: f.nearHigh,
    x: f.x, xConf: f.xConf, crowd: f.crowd, crowdConf: f.crowdConf, crowdFresh: f.crowdFresh,
    breadth: f.breadth, hot: f.hot, nBoard: f.nBoard, med5: f.med5, fear: f.fear,
  };
}
