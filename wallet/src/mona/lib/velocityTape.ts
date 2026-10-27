/**
 * Fast public tape for the velocity book.
 * Every pull: Binance book (last trade) + the forming 1m candle's taker-buy share, Coinbase as the fallback,
 * a ~15s return kept in memory from those polls, Stocktwits (minutes, not hours), the Monad pool's own
 * 15m/1h move from GeckoTerminal, and the daily Fear & Greed print.
 * Cached in layers so a 2s poll does not refetch the slow sources. This can lead the Monad pool and can disagree with it.
 */
import { createServerFn } from '@tanstack/react-start';
import { EMPTY_CROWD, packFast, scoreTwits, type CrowdLeg, type HeatCell, type TapeKey, type TapeLeg, type Twit, type VSymbol } from './velocityBook';

export type MonadMove = { m5: number | null; m15: number | null; h1: number | null };
export type VelocityTape = {
  ok: true;
  at: number;
  fear: number | null;
  fearLabel: string | null;
  legs: Record<TapeKey, TapeLeg>;
  crowd: Record<TapeKey, CrowdLeg>;
  monad: Partial<Record<VSymbol, MonadMove>>;
  /** Monad pool board: GeckoTerminal trending, new and top pools, plus DexScreener on the four venues this desk can swap. */
  market: HeatCell[];
  sources: string[];
} | { ok: false; error: string; at: number };

const PAIRS: Record<TapeKey, string> = { ETH: 'ETH-USD', BTC: 'BTC-USD', SOL: 'SOL-USD' };
const BINANCE: Record<TapeKey, string> = { ETH: 'ETHUSDT', BTC: 'BTCUSDT', SOL: 'SOLUSDT' };
const TWITS: Record<TapeKey, string> = { ETH: 'ETH.X', BTC: 'BTC.X', SOL: 'SOL.X' };
const POOLS: Record<VSymbol, string> = {
  WETH: '0xb02793fe655c1169a8699b4ee462f8ac9c75e402',
  WBTC: '0x0944526d2727b532653e6ca6c4d980461e170a09',
  cbBTC: '0x614b85502b89540bb79be98d5429ec032a78a284',
  SOL: '0xbab9acc9d872c6cadb6dcf4f44bd0b54080a18ea',
};
const USD_POOL = '0x63e48b725540a3db24acf6682a29f877808c53f2';
const TTL = 350;
let cache: { at: number; v: VelocityTape } | null = null;
const bags = new Map<string, { at: number; v: unknown }>();
const ticks: Record<TapeKey, { t: number; px: number }[]> = { ETH: [], BTC: [], SOL: [] };

async function getJson(url: string, ttl: number, ua: string): Promise<unknown> {
  const hit = bags.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.v;
  try {
    const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': ua }, signal: AbortSignal.timeout(7000) });
    if (!r.ok) return hit?.v ?? null;
    const v = await r.json();
    bags.set(url, { at: Date.now(), v });
    return v;
  } catch {
    return hit?.v ?? null;
  }
}

const CB = 'MonadCash/1.0';
const TW = 'Mozilla/5.0 (compatible; MonadCash/1.0)';

function pulse15(key: TapeKey, px: number | null): number | null {
  if (px == null || !(px > 0)) return null;
  const now = Date.now();
  const a = ticks[key];
  const last = a[a.length - 1];
  if (!last || now - last.t >= 700 || Math.abs(last.px - px) / px > 1e-8) a.push({ t: now, px });
  while (a.length > 80 || (a.length && now - a[0].t > 180_000)) a.shift();
  let ref: { t: number; px: number } | null = null;
  for (const x of a) { if (now - x.t >= 12_000) ref = x; else break; }
  if (!ref || !(ref.px > 0) || ref === a[a.length - 1]) return null;
  return ((px - ref.px) / ref.px) * 100;
}

function binanceCandles(raw: unknown): number[][] | null {
  if (!Array.isArray(raw) || !Array.isArray(raw[0])) return null;
  const rows = raw.filter((k): k is unknown[] => Array.isArray(k) && k.length >= 6);
  if (!rows.length) return null;
  return rows.map(k => [Math.floor(Number(k[0]) / 1000), Number(k[3]), Number(k[2]), Number(k[1]), Number(k[4]), Number(k[5])]);
}
function flowStats(raw: unknown): { flow: number | null; flowN: number | null } {
  if (!Array.isArray(raw) || !raw.length) return { flow: null, flowN: null };
  const shares: number[] = [];
  for (const k of raw.slice(-5)) {
    if (!Array.isArray(k)) continue;
    const vol = Number(k[5]);
    const buy = Number(k[9]);
    if (!(vol > 0) || !Number.isFinite(buy)) continue;
    shares.push(Math.min(1, Math.max(0, buy / vol)));
  }
  if (!shares.length) return { flow: null, flowN: null };
  return { flow: shares[shares.length - 1], flowN: +(shares.filter(s => s >= 0.55).length / shares.length).toFixed(2) };
}
function bookShape(raw: unknown): { mid: number | null; book: number | null; spreadBps: number | null } {
  if (!raw || typeof raw !== 'object') return { mid: null, book: null, spreadBps: null };
  const row = raw as { bidPrice?: string; askPrice?: string; bidQty?: string; askQty?: string };
  const bid = Number(row.bidPrice);
  const ask = Number(row.askPrice);
  const bidQty = Number(row.bidQty);
  const askQty = Number(row.askQty);
  const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : bid > 0 ? bid : ask > 0 ? ask : null;
  const spreadBps = bid > 0 && ask > bid && mid ? +(((ask - bid) / mid) * 10000).toFixed(2) : null;
  const book = bidQty > 0 && askQty > 0 ? +((bidQty - askQty) / (bidQty + askQty)).toFixed(3) : null;
  return { mid, book, spreadBps };
}
async function positioning(sym: string): Promise<{ funding: number | null; basisBps: number | null; oi: number | null; ls: number | null }> {
  const [prem, hist, ratio] = await Promise.all([
    getJson(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${sym}`, 60_000, CB),
    getJson(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${sym}&period=5m&limit=13`, 60_000, CB),
    getJson(`https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${sym}&period=15m&limit=1`, 60_000, CB),
  ]);
  const out: { funding: number | null; basisBps: number | null; oi: number | null; ls: number | null } = { funding: null, basisBps: null, oi: null, ls: null };
  if (prem && typeof prem === 'object') {
    const p = prem as { lastFundingRate?: string; markPrice?: string; indexPrice?: string };
    const fund = Number(p.lastFundingRate);
    const mark = Number(p.markPrice);
    const index = Number(p.indexPrice);
    if (Number.isFinite(fund)) out.funding = +(fund * 100).toFixed(4);
    if (mark > 0 && index > 0) out.basisBps = +(((mark - index) / index) * 10000).toFixed(2);
  }
  if (Array.isArray(hist)) {
    const rows = hist
      .map(row => {
        const r = row as { timestamp?: string | number; sumOpenInterest?: string };
        return { t: Number(r.timestamp), v: Number(r.sumOpenInterest) };
      })
      .filter(r => r.v > 0 && Number.isFinite(r.t))
      .sort((a, b) => a.t - b.t);
    const first = rows[0];
    const last = rows[rows.length - 1];
    if (first && last && last.t > first.t) out.oi = +(((last.v - first.v) / first.v) * 100).toFixed(3);
  }
  const lastRatio = Array.isArray(ratio) ? ratio[ratio.length - 1] as { longShortRatio?: string } | undefined : null;
  const ls = lastRatio ? Number(lastRatio.longShortRatio) : NaN;
  if (Number.isFinite(ls)) out.ls = +ls.toFixed(3);
  return out;
}

async function leg(key: TapeKey): Promise<TapeLeg> {
  const product = PAIRS[key];
  const sym = BINANCE[key];
  const [ticker, candles, stats, book, kl, funding] = await Promise.all([
    getJson(`https://api.exchange.coinbase.com/products/${product}/ticker`, 3_000, CB),
    getJson(`https://api.exchange.coinbase.com/products/${product}/candles?granularity=60`, 20_000, CB),
    getJson(`https://api.exchange.coinbase.com/products/${product}/stats`, 60_000, CB),
    getJson(`https://data-api.binance.vision/api/v3/ticker/bookTicker?symbol=${sym}`, 350, CB),
    getJson(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1m&limit=61`, 8_000, CB),
    positioning(sym),
  ]);
  const cb = ticker && typeof ticker === 'object' ? Number((ticker as { price?: string }).price) : NaN;
  const open = stats && typeof stats === 'object' ? Number((stats as { open?: string }).open) : NaN;
  const shape = bookShape(book);
  const px = shape.mid ?? (Number.isFinite(cb) && cb > 0 ? cb : null);
  const bars = binanceCandles(kl) ?? candles;
  const packed = packFast(bars, px, Number.isFinite(open) ? open : null);
  const fl = flowStats(kl);
  return { ...packed, s15: pulse15(key, packed.px), flow: fl.flow, flowN: fl.flowN, book: shape.book, spreadBps: shape.spreadBps, ...funding };
}

function asTwits(raw: unknown): Twit[] {
  const msgs = raw && typeof raw === 'object' ? (raw as { messages?: unknown }).messages : null;
  if (!Array.isArray(msgs)) return [];
  return msgs.map(m => {
    const row = m as { body?: string; created_at?: string; user?: { username?: string }; entities?: { sentiment?: { basic?: string } } };
    const tag = row.entities?.sentiment?.basic;
    return {
      body: String(row.body ?? ''),
      tag: tag === 'Bullish' || tag === 'Bearish' ? tag : null,
      at: String(row.created_at ?? ''),
      user: String(row.user?.username ?? ''),
    };
  });
}

async function crowd(symbol: string): Promise<CrowdLeg> {
  const raw = await getJson(`https://api.stocktwits.com/api/2/streams/symbol/${symbol}.json`, 8_000, TW);
  if (!raw) return EMPTY_CROWD;
  return scoreTwits(asTwits(raw), Date.now());
}

function pct(ch: Record<string, string> | undefined, k: string): number | null {
  const n = Number(ch?.[k]);
  return Number.isFinite(n) ? n : null;
}
function poolMove(row: unknown): { addr: string; move: MonadMove } | null {
  if (!row || typeof row !== 'object') return null;
  const a = (row as { attributes?: { address?: string; price_change_percentage?: Record<string, string> } }).attributes;
  if (!a?.address) return null;
  const addr = a.address.toLowerCase();
  return { addr, move: { m5: pct(a.price_change_percentage, 'm5'), m15: pct(a.price_change_percentage, 'm15'), h1: pct(a.price_change_percentage, 'h1') } };
}

async function monadPools(): Promise<Partial<Record<VSymbol, MonadMove>>> {
  const addrs = Object.values(POOLS).join(',');
  const raw = await getJson(`https://api.geckoterminal.com/api/v2/networks/monad/pools/multi/${addrs}`, 12_000, CB);
  const data = raw && typeof raw === 'object' ? (raw as { data?: unknown }).data : null;
  const rows = Array.isArray(data) ? data : [];
  const byAddr = new Map<string, MonadMove>();
  for (const row of rows) {
    const p = poolMove(row);
    if (p) byAddr.set(p.addr, p.move);
  }
  const out: Partial<Record<VSymbol, MonadMove>> = {};
  for (const [sym, addr] of Object.entries(POOLS) as [VSymbol, string][]) {
    const hit = byAddr.get(addr);
    if (hit) out[sym] = hit;
  }
  return out;
}

async function fearGreed(): Promise<{ fear: number | null; label: string | null }> {
  const j = await getJson('https://api.alternative.me/fng/?limit=1', 600_000, CB) as { data?: { value?: string; value_classification?: string }[] } | null;
  const row = j?.data?.[0];
  const n = row ? Number(row.value) : NaN;
  return { fear: Number.isFinite(n) ? n : null, label: row?.value_classification ?? null };
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
function execOf(addr: string): VSymbol | null {
  const a = addr.toLowerCase();
  for (const [sym, pool] of Object.entries(POOLS) as [VSymbol, string][]) {
    if (a === pool || a.startsWith(pool)) return sym;
  }
  return null;
}
function isUsdPool(addr: string): boolean {
  const a = addr.toLowerCase();
  return a === USD_POOL || a.startsWith(USD_POOL);
}
function symOf(name: string): string {
  const left = name.split('/')[0]?.replace(/\s+\d+(\.\d+)?%$/, '').trim() ?? name;
  return (left || name).slice(0, 14);
}
function geckoRows(raw: unknown): HeatCell[] {
  const data = raw && typeof raw === 'object' ? (raw as { data?: unknown }).data : null;
  if (!Array.isArray(data)) return [];
  const out: HeatCell[] = [];
  for (const row of data) {
    if (!row || typeof row !== 'object') continue;
    const a = (row as { attributes?: Record<string, unknown> }).attributes;
    if (!a) continue;
    const addr = String(a.address ?? '').toLowerCase();
    if (!addr.startsWith('0x')) continue;
    const name = String(a.name ?? addr.slice(0, 10));
    const pc = a.price_change_percentage as Record<string, string> | undefined;
    const vol = a.volume_usd as Record<string, string> | undefined;
    const liq = num(a.reserve_in_usd);
    const h24 = num(vol?.h24);
    if ((liq ?? 0) < 2_000 && (h24 ?? 0) < 1_000) continue;
    out.push({
      id: addr, sym: isUsdPool(addr) ? 'USDCm' : symOf(name), name, m5: pct(pc, 'm5'), h1: pct(pc, 'h1'), h24: pct(pc, 'h24'),
      liq, vol: h24, venue: 'gecko', exec: execOf(addr),
    });
  }
  return out;
}
function dexCell(raw: unknown): HeatCell | null {
  const pairs = raw && typeof raw === 'object' ? (raw as { pairs?: unknown }).pairs : null;
  const p = Array.isArray(pairs) ? pairs[0] : null;
  if (!p || typeof p !== 'object') return null;
  const row = p as {
    pairAddress?: string; chainId?: string;
    baseToken?: { symbol?: string }; quoteToken?: { symbol?: string };
    priceChange?: { m5?: number; h1?: number; h24?: number };
    volume?: { h24?: number }; liquidity?: { usd?: number };
  };
  if (row.chainId && row.chainId !== 'monad') return null;
  const addr = String(row.pairAddress ?? '').toLowerCase();
  if (!addr.startsWith('0x')) return null;
  const base = row.baseToken?.symbol ?? '?';
  const quote = row.quoteToken?.symbol ?? '?';
  return {
    id: addr, sym: isUsdPool(addr) ? 'USDCm' : base.slice(0, 14), name: isUsdPool(addr) ? 'USDCm / WMON' : `${base} / ${quote}`,
    m5: num(row.priceChange?.m5), h1: num(row.priceChange?.h1), h24: num(row.priceChange?.h24),
    liq: num(row.liquidity?.usd), vol: num(row.volume?.h24), venue: 'dex', exec: execOf(addr),
  };
}
function mergeCells(rows: HeatCell[]): HeatCell[] {
  const byId = new Map<string, HeatCell>();
  for (const c of rows) {
    const key = c.exec ? `exec:${c.exec}` : c.id;
    const prev = byId.get(key);
    if (!prev) { byId.set(key, c); continue; }
    const dex = c.venue === 'dex' ? c : prev.venue === 'dex' ? prev : null;
    byId.set(key, {
      id: (dex ?? prev).id,
      sym: prev.exec ? prev.sym : (prev.sym || c.sym),
      name: prev.name.length >= c.name.length ? prev.name : c.name,
      m5: dex?.m5 ?? prev.m5 ?? c.m5,
      h1: dex?.h1 ?? prev.h1 ?? c.h1,
      h24: prev.h24 ?? c.h24,
      liq: Math.max(prev.liq ?? 0, c.liq ?? 0) || null,
      vol: Math.max(prev.vol ?? 0, c.vol ?? 0) || null,
      venue: prev.venue === c.venue ? prev.venue : 'both',
      exec: prev.exec ?? c.exec,
    });
  }
  const all = [...byId.values()];
  const pinned = all.filter(c => c.exec || c.sym === 'USDCm').sort((a, b) => a.sym.localeCompare(b.sym));
  const rest = all.filter(c => !c.exec).sort((a, b) => Math.abs(b.m5 ?? 0) - Math.abs(a.m5 ?? 0) || (b.vol ?? 0) - (a.vol ?? 0));
  return [...pinned, ...rest].slice(0, 48);
}

/** Trending + new + top pools, then DexScreener on the four executable venues. Inner caches keep a 2s poll off the network. A thin reply does not wipe a deeper board for two minutes. */
let marketMemo: { at: number; cells: HeatCell[]; dex: boolean } | null = null;
async function loadMarket(): Promise<{ cells: HeatCell[]; dex: boolean }> {
  const GT = 'https://api.geckoterminal.com/api/v2/networks/monad';
  const dexUrls = [...(Object.values(POOLS) as string[]), USD_POOL].map(a => `https://api.dexscreener.com/latest/dex/pairs/monad/${a}`);
  const [trend, usdPool, ...dexRaw] = await Promise.all([
    getJson(`${GT}/trending_pools?page=1`, 20_000, CB),
    getJson(`${GT}/pools/${USD_POOL}`, 12_000, CB),
    ...dexUrls.map(u => getJson(u, 15_000, CB)),
  ]);
  const more = await Promise.all([
    getJson(`${GT}/new_pools?page=1`, 20_000, CB),
    getJson(`${GT}/trending_pools?page=2`, 25_000, CB),
    getJson(`${GT}/pools?page=1`, 30_000, CB),
  ]);
  const dexCells = dexRaw.map(dexCell).filter((c): c is HeatCell => !!c);
  const usdOne = usdPool && typeof usdPool === 'object' && (usdPool as { data?: unknown }).data && !Array.isArray((usdPool as { data?: unknown }).data)
    ? { data: [(usdPool as { data: unknown }).data] }
    : usdPool;
  const cells = mergeCells([...geckoRows(trend), ...geckoRows(usdOne), ...more.flatMap(geckoRows), ...dexCells]);
  const dex = dexCells.length > 0 || cells.some(c => c.venue !== 'gecko');
  if (marketMemo && cells.length + 8 < marketMemo.cells.length && Date.now() - marketMemo.at < 120_000) return marketMemo;
  if (cells.length) marketMemo = { at: Date.now(), cells, dex };
  return { cells, dex };
}

type SlowTape = [
  CrowdLeg,
  CrowdLeg,
  CrowdLeg,
  { fear: number | null; label: string | null },
  Partial<Record<VSymbol, MonadMove>>,
  { cells: HeatCell[]; dex: boolean },
];
let lastSlow: SlowTape | null = null;

async function pull(): Promise<VelocityTape> {
  const [eth, btc, sol] = await Promise.all([leg('ETH'), leg('BTC'), leg('SOL')]);
  const slow = await Promise.race([
    Promise.all([
      crowd(TWITS.ETH), crowd(TWITS.BTC), crowd(TWITS.SOL),
      fearGreed(),
      monadPools(),
      loadMarket(),
    ]),
    new Promise<null>(resolve => { setTimeout(() => resolve(null), 350); }),
  ]);
  if (slow) lastSlow = slow;
  const used = slow ?? lastSlow;
  const [ceth, cbtc, csol, fg, monad, market] = used ?? [
    EMPTY_CROWD,
    EMPTY_CROWD,
    EMPTY_CROWD,
    { fear: null, label: null },
    {} as Partial<Record<VSymbol, MonadMove>>,
    { cells: [] as HeatCell[], dex: false },
  ];
  const legs = { ETH: eth, BTC: btc, SOL: sol };
  const social = { ETH: ceth, BTC: cbtc, SOL: csol };
  const sources = ['Binance book + taker flow', 'Coinbase'];
  if (Object.keys(monad).length) sources.push('Monad pools');
  if (market.cells.length) sources.push(`Monad board ${market.cells.length}`);
  if (market.dex) sources.push('DexScreener');
  if (ceth.score != null || cbtc.score != null || csol.score != null) sources.push('Stocktwits');
  if (fg.fear != null) sources.push('Fear & Greed');
  const anyPx = eth.px != null || btc.px != null || sol.px != null;
  if (!anyPx && ceth.score == null && cbtc.score == null && csol.score == null) {
    return { ok: false, error: 'Price tape and Stocktwits both failed', at: Math.floor(Date.now() / 1000) };
  }
  return { ok: true, at: Math.floor(Date.now() / 1000), fear: fg.fear, fearLabel: fg.label, legs, crowd: social, monad, market: market.cells, sources };
}

export const readVelocityTape = createServerFn({ method: 'GET' }).handler(async (): Promise<VelocityTape> => {
  const now = Date.now();
  if (cache && cache.v.ok && now - cache.at < TTL) return cache.v;
  try {
    const v = await pull();
    if (v.ok) cache = { at: now, v };
    else if (cache && now - cache.at < 60_000) return cache.v;
    return v;
  } catch (e) {
    if (cache && now - cache.at < 60_000) return cache.v;
    return { ok: false, error: e instanceof Error ? e.message : 'tape failed', at: Math.floor(now / 1000) };
  }
});
