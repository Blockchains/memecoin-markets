// Wallet-direct momentum swaps. The stream spends the connected wallet, not the vault,
// so a keeper executor cannot pause or refuse the trade. A zero quote is not a fill.
import { createPublicClient, encodeFunctionData, formatUnits, http, parseAbi, type Address, type Hex, type PublicClient } from 'viem';
import { billWhenMined } from './deskSession';
import { buyPath, type Route } from './momentumDepth';
import { PCS, USDC, WMON, assetBy, quoteData, quoteOut, routerAbi, slot0Abi, type Asset } from './momentumCore';

export type Pay = 'MON' | 'USDC' | 'WMON';
/** USDCm is Circle USDC on Monad. Wallets and Aave call the same token monUSDC. */
export const payLabel = (pay: Pay) => (pay === 'USDC' ? 'USDCm' : pay);
export function formatPay(pay: Pay, v: bigint): string {
  const n = Number(formatUnits(v, pay === 'USDC' ? 6 : 18));
  if (!Number.isFinite(n)) return '–';
  return n.toLocaleString('en-GB', { maximumFractionDigits: pay === 'USDC' ? 2 : n >= 100 ? 2 : 4 });
}
export type Quoted = { out: bigint; fee: number; hop: boolean; viaFee: number };

const FEES = [100, 500, 2500, 10000];
const erc = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);
const exactInAbi = parseAbi([
  'function exactInput((bytes path,address recipient,uint256 amountIn,uint256 amountOutMinimum)) payable returns (uint256 amountOut)',
]);

export const GAS_RESERVE = 20_000_000_000_000_000n; // 0.02 MON left for the signature
export const minOutOf = (out: bigint) => (out > 0n ? (out * 9900n) / 10_000n : 0n);

/** Half the spot, then wider if the pool moved. A one-block change cannot miss the first floor, and zero is never sent. */
export function closeMin(quoted: bigint, bps = 5000n): bigint {
  if (quoted <= 0n || bps <= 0n) return 0n;
  const min = (quoted * bps) / 10_000n;
  return min > 0n ? min : 1n;
}

async function q(pub: PublicClient, tokenIn: Address, tokenOut: Address, amountIn: bigint, fee: number): Promise<bigint> {
  if (amountIn <= 0n) return 0n;
  try {
    const r = await pub.call({ to: PCS.quoter, data: quoteData(tokenIn, tokenOut, amountIn, fee) });
    return quoteOut(r.data);
  } catch { return 0n; }
}

/** Best non-zero buy. MON and WMON use the asset's own pool. USDC prefers a direct pool, then USDC → WMON → asset. */
export async function quoteBuy(pub: PublicClient, asset: Asset, pay: Pay, amountIn: bigint): Promise<Quoted | null> {
  if (amountIn <= 0n) return null;
  if (pay !== 'USDC') {
    const out = await q(pub, WMON, asset.address, amountIn, asset.fee);
    return out > 0n ? { out, fee: asset.fee, hop: false, viaFee: 500 } : null;
  }
  const directs = await Promise.all(FEES.map(async fee => ({ fee, out: await q(pub, USDC, asset.address, amountIn, fee) })));
  const best = directs.reduce((a, b) => (b.out > a.out ? b : a), { fee: 500, out: 0n });
  if (best.out > 0n) return { out: best.out, fee: best.fee, hop: false, viaFee: 500 };
  const mid = await q(pub, USDC, WMON, amountIn, 500);
  const hop = mid > 0n ? await q(pub, WMON, asset.address, mid, asset.fee) : 0n;
  return hop > 0n ? { out: hop, fee: asset.fee, hop: true, viaFee: 500 } : null;
}

const ALT_RPC = 'https://rpc-mainnet.monadinfra.com';
let altPub: PublicClient | null = null;
function opinionPub(pub: PublicClient): PublicClient {
  if (altPub) return altPub;
  const chain = pub.chain ?? { id: 143, name: 'Monad', nativeCurrency: { name: 'MON', symbol: 'MON', decimals: 18 }, rpcUrls: { default: { http: [ALT_RPC] } } };
  altPub = createPublicClient({ chain, transport: http(ALT_RPC, { batch: false, retryCount: 0, timeout: 4_000 }) });
  return altPub;
}

/** Two independent nodes must agree within 2%. The lower price is the one the minimum is built from. */
export function agreeOut(primary: bigint, other: bigint): bigint {
  if (primary <= 0n || other <= 0n) throw new Error(other <= 0n ? 'A second node did not confirm the quote. Nothing was sent.' : 'The quote was empty. Nothing was sent.');
  const hi = primary > other ? primary : other;
  const lo = primary > other ? other : primary;
  if ((hi - lo) * 100n / hi > 2n) throw new Error('Two nodes disagree on the price. Nothing was sent.');
  return lo;
}

export function quoteOnSecond<T>(pub: PublicClient, read: (pub: PublicClient) => Promise<T>): Promise<T> {
  return read(opinionPub(pub));
}

export async function samePrice(pub: PublicClient, primary: bigint, again: (pub: PublicClient) => Promise<bigint>): Promise<bigint> {
  return agreeOut(primary, await again(opinionPub(pub)).catch(() => 0n));
}

/** What selling `qty` of the asset returns in the coin that paid for it. */
export async function quoteSellTo(pub: PublicClient, asset: Asset, qty: bigint, fill: Pick<WalletFill, 'pay' | 'hop' | 'fee' | 'viaFee'>): Promise<bigint> {
  if (qty <= 0n) return 0n;
  if (fill.pay === 'USDC') {
    if (!fill.hop) return q(pub, asset.address, USDC, qty, fill.fee);
    const mid = await q(pub, asset.address, WMON, qty, fill.fee);
    return mid > 0n ? q(pub, WMON, USDC, mid, fill.viaFee) : 0n;
  }
  return q(pub, asset.address, WMON, qty, fill.fee);
}

const single = (tokenIn: Address, tokenOut: Address, fee: number, recipient: Address, amountIn: bigint, minOut: bigint) =>
  encodeFunctionData({
    abi: routerAbi,
    functionName: 'exactInputSingle',
    args: [{ tokenIn, tokenOut, fee, recipient, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }],
  });

const hopPath = (tokens: Address[], fees: number[]): Hex =>
  buyPath({ id: 'w', venue: 'pcs', tokens, fees, label: '' } as Route);

export type Fund = 'MON' | 'WETH' | 'WBTC' | 'USDC';

const FUND_GAS = 5_000_000_000_000_000n; // 0.005 MON, enough for the signature
const FUND_MIN = 500_000_000_000_000_000n; // 0.5 MON, the smallest size that still lights a button

/** Which of MON, USDC, wETH and wBTC can pay for this card. A button lights on a tradable balance, not on a fresh quote. */
export function fundPlan(
  card: string,
  fund: Fund,
  book: { walletMon: bigint; vaultMon: bigint; weth: bigint; wbtc: bigint; usdc: bigint; sizeMon: bigint },
): { ok: boolean; amountIn: bigint } {
  if (fund === 'MON') {
    const want = book.sizeMon;
    if (want < FUND_MIN) return { ok: false, amountIn: 0n };
    const walletRoom = book.walletMon > GAS_RESERVE ? book.walletMon - GAS_RESERVE : 0n;
    const vaultRoom = book.vaultMon >= want ? book.vaultMon : 0n;
    const room = walletRoom > vaultRoom ? walletRoom : vaultRoom;
    if (room < want) return { ok: false, amountIn: 0n };
    return { ok: true, amountIn: want };
  }
  if (fund === 'USDC') {
    if (card === 'USDCm') return { ok: false, amountIn: 0n };
    const want = book.sizeMon >= FUND_MIN ? book.sizeMon : 0n;
    const spot = spotNow('USDCm');
    if (!spot || want <= 0n || book.usdc <= 1_000_000n) return { ok: false, amountIn: 0n };
    if (book.walletMon < FUND_GAS && book.vaultMon < FUND_GAS) return { ok: false, amountIn: 0n };
    const need = usdcForMon(spot.sqrt, want);
    if (need <= 0n) return { ok: false, amountIn: 0n };
    if (book.usdc >= need) return { ok: true, amountIn: need };
    const heldMon = monForUsdc(spot.sqrt, book.usdc);
    if (heldMon < FUND_MIN) return { ok: false, amountIn: 0n };
    return { ok: true, amountIn: book.usdc };
  }
  if (card === fund) return { ok: false, amountIn: 0n };
  const bal = fund === 'WETH' ? book.weth : book.wbtc;
  const dust = fund === 'WETH' ? 10n ** 14n : 1_000n;
  const spot = spotNow(fund);
  const want = book.sizeMon >= FUND_MIN ? book.sizeMon : 0n;
  if (!spot || want <= 0n || bal <= dust) return { ok: false, amountIn: 0n };
  if (book.walletMon < FUND_GAS && book.vaultMon < FUND_GAS) return { ok: false, amountIn: 0n };
  const need = qtyAtSpot(want, spot.sqrt, spot.mon);
  if (need <= dust) return { ok: false, amountIn: 0n };
  if (bal >= need) return { ok: true, amountIn: need };
  const heldMon = monWeiAtSpot(spot.sqrt, spot.mon, bal);
  if (heldMon < FUND_MIN) return { ok: false, amountIn: 0n };
  return { ok: true, amountIn: bal };
}

/** Buy `target` with wETH or wBTC in one hop through WMON. The wrapped coin is the input. Nothing is unwrapped. */
export function fundTx(account: Address, target: Asset, fund: Asset, amountIn: bigint, out: bigint): { to: Address; data: Hex } {
  const minOut = closeMin(out);
  if (minOut <= 0n) throw new Error('The swap has no minimum. Nothing was sent.');
  const data = encodeFunctionData({
    abi: exactInAbi, functionName: 'exactInput',
    args: [{ path: hopPath([fund.address, WMON, target.address], [fund.fee, target.fee]), recipient: account, amountIn, amountOutMinimum: minOut }],
  });
  return { to: PCS.router, data };
}

export function buyTx(account: Address, asset: Asset, pay: Pay, amountIn: bigint, quoted: Quoted): { to: Address; data: Hex; value?: bigint } {
  const minOut = closeMin(quoted.out);
  if (minOut <= 0n) throw new Error('The swap has no minimum. Nothing was sent.');
  if (pay === 'USDC' && quoted.hop) {
    const data = encodeFunctionData({
      abi: exactInAbi, functionName: 'exactInput',
      args: [{ path: hopPath([USDC, WMON, asset.address], [quoted.viaFee, quoted.fee]), recipient: account, amountIn, amountOutMinimum: minOut }],
    });
    return { to: PCS.router, data };
  }
  const data = single(pay === 'USDC' ? USDC : WMON, asset.address, quoted.fee, account, amountIn, minOut);
  return { to: PCS.router, data, value: pay === 'MON' ? amountIn : undefined };
}

/** Raw USDC (6 dp) for a WMON amount, from the WMON/USDC pool. token0 is WMON. */
export function usdcForMon(sqrt: bigint, monWei: bigint): bigint {
  if (sqrt <= 0n || monWei <= 0n) return 0n;
  return (monWei * sqrt / Q96) * sqrt / Q96;
}

/** MON wei a raw USDC amount is worth. The inverse of usdcForMon. */
export function monForUsdc(sqrt: bigint, usdcRaw: bigint): bigint {
  if (sqrt <= 0n || usdcRaw <= 0n) return 0n;
  return ((usdcRaw * Q96) / sqrt * Q96) / sqrt;
}

/** Sell the asset for USDC in one hop through WMON. The coin stays USDC. It is not unwrapped. */
export function sellToUsdcTx(account: Address, asset: Asset, qty: bigint, usdcOut: bigint, bps = 5000n): { to: Address; data: Hex } {
  const minOut = closeMin(usdcOut, bps);
  if (minOut <= 0n) throw new Error('The swap has no minimum. Nothing was sent.');
  const data = encodeFunctionData({
    abi: exactInAbi, functionName: 'exactInput',
    args: [{ path: hopPath([asset.address, WMON, USDC], [asset.fee, 500]), recipient: account, amountIn: qty, amountOutMinimum: minOut }],
  });
  return { to: PCS.router, data };
}

export function sellTx(account: Address, asset: Asset, fill: Pick<WalletFill, 'pay' | 'hop' | 'fee' | 'viaFee'>, qty: bigint, quotedOut: bigint, bps = 5000n): { to: Address; data: Hex } {
  const minOut = closeMin(quotedOut, bps);
  if (minOut <= 0n) throw new Error('The swap has no minimum. Nothing was sent.');
  if (fill.pay === 'USDC' && fill.hop) {
    const data = encodeFunctionData({
      abi: exactInAbi, functionName: 'exactInput',
      args: [{ path: hopPath([asset.address, WMON, USDC], [asset.fee, fill.viaFee || 500]), recipient: account, amountIn: qty, amountOutMinimum: minOut }],
    });
    return { to: PCS.router, data };
  }
  const tokenOut = fill.pay === 'USDC' ? USDC : WMON;
  return { to: PCS.router, data: single(asset.address, tokenOut, asset.fee, account, qty, minOut) };
}

/** Turn WMON the wallet just received back into native MON. */
export function unwrapMonTx(amount: bigint): { to: Address; data: Hex } {
  return { to: WMON, data: encodeFunctionData({ abi: parseAbi(['function withdraw(uint256)']), functionName: 'withdraw', args: [amount] }) };
}

export function approveTx(token: Address, amount: bigint): { to: Address; data: Hex } {
  return { to: token, data: encodeFunctionData({ abi: erc, functionName: 'approve', args: [PCS.router, amount] }) };
}

/** A direct eth_call. Multicall on this chain has been returning 0 for token balances the wallet actually holds. */
export async function tokenBalanceOf(pub: PublicClient, token: Address, who: Address): Promise<bigint> {
  const data = encodeFunctionData({ abi: erc, functionName: 'balanceOf', args: [who] });
  const r = await pub.call({ to: token, data });
  const raw = r.data ?? '0x';
  if (raw === '0x' || raw.length < 66) throw new Error('balance unread');
  return BigInt(raw);
}

/** The larger of two nodes. A lagging zero must not hide a coin the other node can see. */
export async function tokenBalanceSeen(pubs: PublicClient[], token: Address, who: Address): Promise<bigint | null> {
  const rows = await Promise.all(pubs.map(pub => tokenBalanceOf(pub, token, who).catch(() => null)));
  let best: bigint | null = null;
  for (const v of rows) {
    if (v == null) continue;
    if (best == null || v > best) best = v;
  }
  return best;
}

export async function allowance(pub: PublicClient, token: Address, owner: Address): Promise<bigint> {
  try {
    const data = encodeFunctionData({ abi: erc, functionName: 'allowance', args: [owner, PCS.router] });
    const r = await pub.call({ to: token, data });
    const raw = r.data ?? '0x';
    if (raw === '0x' || raw.length < 66) return 0n;
    return BigInt(raw);
  } catch { return 0n; }
}

export type WalletFill = {
  id: string;
  symbol: string;
  idx: number;
  qty: string;
  spent: string;
  pay: Pay;
  hop: boolean;
  fee: number;
  viaFee: number;
  holdH: number;
  lossPct: number;
  targetPct: number;
  name: string;
  openedAt: number;
};

const fillKey = (account: string) => `pp.wfill.${account.toLowerCase()}`;
const FILL_PREFIX = 'pp.wfill.';
let bookVersion = 0;
const bookListeners = new Set<() => void>();
function bumpBooks() {
  bookVersion += 1;
  bookListeners.forEach(fn => fn());
}

/** Every address that has a saved trade book, including ones no longer the active vault. */
export function listFillHolders(): string[] {
  const out: string[] = [];
  if (typeof localStorage === 'undefined') return out;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(FILL_PREFIX)) continue;
      const holder = k.slice(FILL_PREFIX.length);
      if (/^0x[0-9a-f]{40}$/.test(holder)) out.push(holder);
    }
  } catch { /* private mode */ }
  return out;
}
const fillCache = new Map<string, { raw: string; rows: WalletFill[] }>();
const fillListeners = new Map<string, Set<() => void>>();
const closingIds = new Set<string>();

/** One close per coin at a time, across the desk and the wallet. */
export function claimClose(id: string): boolean {
  if (closingIds.has(id)) return false;
  closingIds.add(id);
  return true;
}
export function releaseClose(id: string) {
  closingIds.delete(id);
}

function parseRows(raw: string): WalletFill[] {
  if (!raw) return [];
  try {
    const xs = JSON.parse(raw) as WalletFill[];
    if (!Array.isArray(xs)) return [];
    const out: WalletFill[] = [];
    for (const x of xs) {
      try {
        if (x && typeof x.qty === 'string' && typeof x.spent === 'string' && BigInt(x.qty) > 0n) out.push(x);
      } catch { /* one bad row does not hide the rest */ }
    }
    return out;
  } catch { return []; }
}

export function readFills(account: string): WalletFill[] {
  const key = account.toLowerCase();
  let raw = '';
  try { raw = localStorage.getItem(fillKey(key)) ?? ''; } catch { raw = ''; }
  const hit = fillCache.get(key);
  if (hit && hit.raw === raw) return hit.rows;
  const rows = parseRows(raw);
  fillCache.set(key, { raw, rows });
  return rows;
}

export function writeFills(account: string, rows: WalletFill[]) {
  const key = account.toLowerCase();
  const raw = JSON.stringify(rows);
  try { localStorage.setItem(fillKey(key), raw); } catch { /* private mode */ }
  fillCache.set(key, { raw, rows: parseRows(raw) });
  fillListeners.get(key)?.forEach(fn => fn());
  bumpBooks();
}

export function subscribeFills(account: string, fn: () => void) {
  const key = account.toLowerCase();
  let set = fillListeners.get(key);
  if (!set) { set = new Set(); fillListeners.set(key, set); }
  set.add(fn);
  return () => { set!.delete(fn); };
}

const HELD_DUST: Record<'WBTC' | 'WETH' | 'USDCm', bigint> = { WBTC: 1_000n, WETH: 10n ** 14n, USDCm: 1_000_000n };

/** Wallet wBTC, wETH and USDCm that no open trade already accounts for. They stay as the token and sell as a normal position. */
export function syncWalletAssets(account: Address, balances: { WBTC: bigint; WETH: bigint; USDCm: bigint }) {
  let next = readFills(account);
  let changed = false;
  for (const symbol of ['WBTC', 'WETH', 'USDCm'] as const) {
    const a = assetBy(symbol);
    if (!a) continue;
    const id = `held-${symbol}`;
    const others = next.filter(f => f.id !== id);
    let booked = 0n;
    for (const f of others) if (f.symbol === symbol) booked += BigInt(f.qty || '0');
    const loose = balances[symbol] > booked ? balances[symbol] - booked : 0n;
    const prev = next.find(f => f.id === id);
    if (loose <= HELD_DUST[symbol]) {
      if (prev) { next = others; changed = true; }
      continue;
    }
    if (prev && prev.qty === loose.toString()) continue;
    const spot = spotNow(symbol);
    const mark = spot ? monWeiAtSpot(spot.sqrt, spot.mon, loose) : 0n;
    if (mark <= 0n && !prev) continue;
    const row: WalletFill = {
      id, symbol, idx: a.idx, qty: loose.toString(),
      spent: (mark > 0n ? mark : BigInt(prev?.spent || '0')).toString(),
      pay: 'MON', hop: false, fee: a.fee, viaFee: a.fee,
      holdH: prev?.holdH ?? 24, lossPct: prev?.lossPct ?? 5, targetPct: prev?.targetPct ?? 5,
      name: symbol === 'WBTC' ? 'Wallet wBTC' : symbol === 'WETH' ? 'Wallet wETH' : 'Wallet USDCm',
      openedAt: prev?.openedAt ?? Math.floor(Date.now() / 1000),
    };
    next = [row, ...others];
    changed = true;
  }
  if (changed) writeFills(account, next);
}

export function subscribeBooks(fn: () => void) {
  bookListeners.add(fn);
  return () => { bookListeners.delete(fn); };
}

type HeldSnap = { holder: string; fill: WalletFill }[];
let heldSnap: { v: number; rows: HeldSnap } = { v: -1, rows: [] };

/** Every open trade, from the wallet and from every vault that has one. */
export function readAllHeld(): HeldSnap {
  if (heldSnap.v === bookVersion) return heldSnap.rows;
  const rows: HeldSnap = [];
  const seen = new Set<string>();
  for (const holder of listFillHolders()) {
    for (const fill of readFills(holder)) {
      if (seen.has(fill.id)) continue;
      seen.add(fill.id);
      rows.push({ holder, fill });
    }
  }
  heldSnap = { v: bookVersion, rows };
  return rows;
}

export type CloseResult = { ok: boolean; gone: boolean; text: string };

const approvedTokens = new Set<string>();

/** Sell one wallet fill back to the coin that paid for it. The price already on the card is the price. No quoter. */
export async function sellFill(
  pub: PublicClient,
  account: Address,
  fill: WalletFill,
  send: (req: { to: Address; data: Hex; gas?: bigint; quick?: boolean; broadcast?: boolean }) => Promise<unknown>,
  need: () => Promise<boolean>,
  knownOut?: bigint | null,
  take: 'MON' | 'USDC' = 'MON',
): Promise<CloseResult> {
  if (!claimClose(fill.id)) return { ok: false, gone: false, text: 'Close already signing.' };
  const a = assetBy(fill.symbol);
  if (!a) { releaseClose(fill.id); return { ok: false, gone: false, text: 'Unknown asset.' }; }
  const within = <T,>(work: Promise<T>, ms: number, fallback: T) => Promise.race([
    work.catch(() => fallback),
    new Promise<T>(resolve => { setTimeout(() => resolve(fallback), ms); }),
  ]);
  try {
    const ready = need();
    const spot = spotNow(fill.symbol);
    let qty = spot && fill.pay !== 'USDC' ? tradeQty(BigInt(fill.qty), BigInt(fill.spent), spot.sqrt, spot.mon) : BigInt(fill.qty);
    if (qty <= 0n) return { ok: false, gone: false, text: 'Nothing to close. Nothing was sent.' };
    let quoted = knownOut && knownOut > 0n ? knownOut : 0n;
    if (quoted <= 0n && spot && fill.pay !== 'USDC') quoted = monWeiAtSpot(spot.sqrt, spot.mon, qty);
    if (quoted <= 0n && fill.pay !== 'USDC') {
      const fresh = await within(readSpots(pub, [fill.symbol]).then(s => s[fill.symbol] ?? null), 120, null);
      if (fresh) {
        const sized = tradeQty(BigInt(fill.qty), BigInt(fill.spent), fresh.sqrt, fresh.mon);
        quoted = monWeiAtSpot(fresh.sqrt, fresh.mon, sized > 0n ? sized : qty);
      }
    }
    if (quoted <= 0n) return { ok: false, gone: false, text: 'No pool price. Nothing was sent.' };
    if (!(await ready)) return { ok: false, gone: false, text: 'Wallet did not confirm. Nothing was sent.' };
    const held = await within(
      pub.readContract({ address: a.address, abi: erc, functionName: 'balanceOf', args: [account] }).then(v => v as bigint).catch(() => null),
      800,
      null as bigint | null,
    );
    if (held != null && held < qty) qty = held;
    if (qty <= 0n) return { ok: true, gone: true, text: 'Already back in the wallet.' };
    if (spot && fill.pay !== 'USDC') {
      const marked = monWeiAtSpot(spot.sqrt, spot.mon, qty);
      if (marked > 0n) quoted = marked;
    }
    if (take === 'USDC' && fill.symbol === 'USDCm') return { ok: true, gone: false, text: 'Already USDC. Nothing was sent.' };
    let usdcOut = 0n;
    if (take === 'USDC') {
      const usd = spotNow('USDCm') ?? (await within(readSpots(pub, ['USDCm']).then(s => s.USDCm ?? null), 150, null));
      const mon = quoted > 0n ? quoted : 0n;
      usdcOut = usd && mon > 0n ? usdcForMon(usd.sqrt, mon) : 0n;
      if (usdcOut <= 0n) return { ok: false, gone: false, text: 'No USDC price. Nothing was sent.' };
    }
    const wmonBefore = await within(
      pub.readContract({ address: WMON, abi: erc, functionName: 'balanceOf', args: [account] }).then(v => v as bigint).catch(() => 0n),
      200,
      0n,
    );
    const allowKey = `${account.toLowerCase()}:${a.address.toLowerCase()}`;
    let allowedNow = approvedTokens.has(allowKey) ? qty : await within(allowance(pub, a.address, account), 400, 0n);
    if (allowedNow < qty) {
      await send({ ...approveTx(a.address, qty), gas: 80_000n, quick: true, broadcast: true });
      for (let i = 0; i < 15; i++) {
        allowedNow = await allowance(pub, a.address, account).catch(() => 0n);
        if (allowedNow >= qty) break;
        await new Promise(r => setTimeout(r, 200));
      }
    }
    if (allowedNow < qty) return { ok: false, gone: false, text: 'The token is not approved yet. Nothing was sold.' };
    approvedTokens.add(allowKey);
    const fits = async (to: Address, data: Hex) => {
      try {
        await pub.call({ account, to, data });
        return true;
      } catch {
        return false;
      }
    };
    let built: { to: Address; data: Hex } | null = null;
    for (const bps of [5000n, 2000n, 500n]) {
      const live = spotNow(fill.symbol) ?? spot;
      if (live && take !== 'USDC') {
        const marked = monWeiAtSpot(live.sqrt, live.mon, qty);
        if (marked > 0n) quoted = marked;
      }
      if (take === 'USDC') {
        const usd = spotNow('USDCm');
        const again = usd && quoted > 0n ? usdcForMon(usd.sqrt, quoted) : 0n;
        if (again > 0n) usdcOut = again;
        const tx = sellToUsdcTx(account, a, qty, usdcOut, bps);
        if (await fits(tx.to, tx.data)) { built = tx; break; }
      } else {
        const tx = sellTx(account, a, { ...fill, fee: a.fee }, qty, quoted, bps);
        if (await fits(tx.to, tx.data)) { built = tx; break; }
      }
    }
    if (!built) {
      built = take === 'USDC'
        ? sellToUsdcTx(account, a, qty, usdcOut, 500n)
        : sellTx(account, a, { ...fill, fee: a.fee }, qty, quoted, 500n);
    }
    const sent = await send({ ...built, gas: take === 'USDC' ? 420_000n : 350_000n, quick: true, broadcast: true }) as { transactionHash?: Hex };
    const hash = sent?.transactionHash;
    let landed = false;
    if (hash) {
      const rc = await within(
        pub.waitForTransactionReceipt({ hash, timeout: 1_500, pollingInterval: 200 }).catch(() => null),
        1_700,
        null as { status: string; gasUsed?: bigint; effectiveGasPrice?: bigint } | null,
      );
      if (rc && rc.status === 'reverted') return { ok: false, gone: false, text: 'The close was rejected. The position is still open. Nothing else was sent.' };
      if (rc && rc.status === 'success') landed = true;
      billWhenMined(pub, hash, rc ?? undefined);
    }
    if (!landed) {
      const left = await within(
        pub.readContract({ address: a.address, abi: erc, functionName: 'balanceOf', args: [account] }).then(v => v as bigint).catch(() => null),
        400,
        null as bigint | null,
      );
      const stillThere = left == null || held == null || left * 100n > held * 90n;
      if (stillThere) return { ok: false, gone: false, text: 'The close has not landed. The position is still open.' };
    }
    if (take !== 'USDC' && fill.pay === 'MON') {
      let delta = 0n;
      for (let i = 0; i < 12; i++) {
        const now = await pub.readContract({ address: WMON, abi: erc, functionName: 'balanceOf', args: [account] }).then(v => v as bigint).catch(() => wmonBefore);
        if (now > wmonBefore) { delta = now - wmonBefore; break; }
        await new Promise(r => setTimeout(r, 200));
      }
      if (delta > 0n) {
        try { await send({ ...unwrapMonTx(delta), gas: 80_000n, quick: true, broadcast: true }); }
        catch { return { ok: true, gone: true, text: 'Sold. The MON is still wrapped. Open WMON to spend it.' }; }
      }
    }
    return { ok: true, gone: true, text: take === 'USDC' ? 'Closed into USDC.' : `Closed back to ${payLabel(fill.pay)}.` };
  } finally {
    releaseClose(fill.id);
  }
}

export async function markFill(pub: PublicClient, account: Address, fill: WalletFill): Promise<bigint | null> {
  const marked = await markFills(pub, account, [fill]);
  return marked[fill.id] ?? null;
}

const Q96 = 2n ** 96n;

/** MON wei that `qty` of the asset is worth at a v3 sqrt price. This is the pool price, not a sell-all quote. */
export function monWeiAtSpot(sqrt: bigint, token0IsMon: boolean, qty: bigint): bigint {
  if (sqrt <= 0n || qty <= 0n) return 0n;
  if (token0IsMon) return ((qty * Q96) / sqrt * Q96) / sqrt;
  return ((qty * sqrt) / Q96 * sqrt) / Q96;
}

/** Token amount a MON spend buys at that same spot. The inverse of monWeiAtSpot. */
export function qtyAtSpot(spentMon: bigint, sqrt: bigint, token0IsMon: boolean): bigint {
  if (sqrt <= 0n || spentMon <= 0n) return 0n;
  if (token0IsMon) return ((spentMon * sqrt) / Q96 * sqrt) / Q96;
  return ((spentMon * Q96) / sqrt * Q96) / sqrt;
}

/** Coins this fill may claim. Half again more than the spend buys at spot is a doubled record, not a rally. */
export function tradeQty(qty: bigint, spent: bigint, sqrt: bigint, token0IsMon: boolean): bigint {
  if (qty <= 0n) return 0n;
  if (spent <= 0n || sqrt <= 0n) return qty;
  const fair = qtyAtSpot(spent, sqrt, token0IsMon);
  if (fair <= 0n) return qty;
  return qty > fair + fair / 2n ? fair : qty;
}

/** Tokens this swap added. A vault delta far from the quote swallowed another lot, or missed this one. */
export function recordedQty(measured: bigint, quoted: bigint): bigint {
  if (quoted <= 0n) return measured > 0n ? measured : 0n;
  if (measured <= 0n) return quoted;
  const lo = quoted - quoted / 10n;
  const hi = quoted + quoted / 10n;
  return measured < lo || measured > hi ? quoted : measured;
}

/** What each open fill is worth at the pool. No quoter, so a close is not stuck behind these reads.
 *  A record worth under half the MON spent is the short-quantity bug and is repriced at the stake.
 *  A record worth far more than its siblings is a doubled balance and is brought back to their mark.
 *  Anything still more than half away from the stake is a bad coin count, not a move. */
export async function markFills(pub: PublicClient, _account: Address, fills: WalletFill[]): Promise<Record<string, bigint>> {
  const out: Record<string, bigint> = {};
  const spots = await readSpots(pub, fills.map(f => f.symbol));
  const draft: { id: string; symbol: string; spent: bigint; mark: bigint; sqrt: bigint; mon: boolean; qty: bigint; spot: boolean }[] = [];
  for (const f of fills) {
    const a = assetBy(f.symbol);
    if (!a) continue;
    const qty = BigInt(f.qty);
    const spent = BigInt(f.spent);
    if (qty <= 0n || spent <= 0n) continue;
    const spot = spots[f.symbol];
    if (spot && f.pay !== 'USDC') {
      let mark = monWeiAtSpot(spot.sqrt, spot.mon, qty);
      // Worse than half the spend is a short record, not a crash. A real move of that size does not happen in a few blocks.
      if (mark > 0n && mark * 2n < spent) mark = spent;
      if (mark <= 0n) continue;
      draft.push({ id: f.id, symbol: f.symbol, spent, mark, sqrt: spot.sqrt, mon: spot.mon, qty, spot: true });
      continue;
    }
    // A missed pool read still has to pass the same sibling check. The raw sell quote of a doubled balance is not a profit.
    const quoted = await quoteSellTo(pub, a, qty, f);
    if (quoted <= 0n) continue;
    draft.push({ id: f.id, symbol: f.symbol, spent, mark: quoted, sqrt: 0n, mon: false, qty, spot: false });
  }
  const groups = new Map<string, typeof draft>();
  for (const d of draft) {
    const xs = groups.get(d.symbol) ?? [];
    xs.push(d);
    groups.set(d.symbol, xs);
  }
  for (const xs of groups.values()) {
    const ratios = xs.map(d => (d.mark * 10_000n) / d.spent).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const mid = ratios[Math.floor((ratios.length - 1) / 2)] ?? 10_000n;
    // Only copy a sibling percent when that sibling is a normal mark, not another doubled record.
    const midOk = mid >= 8_000n && mid <= 12_000n;
    for (const d of xs) {
      const ratio = (d.mark * 10_000n) / d.spent;
      const off = xs.length >= 2 && midOk && (ratio > (mid * 6n) / 5n || ratio * 6n < mid * 5n);
      let mark = off ? (d.spent * mid) / 10_000n : d.mark;
      // Half away from the stake is a bad coin count. Price what this spend buys, then refuse anything still outside.
      const hi = d.spent + d.spent / 2n;
      if (mark > hi || (mark > 0n && mark * 2n < d.spent)) {
        if (d.spot) {
          const atFair = monWeiAtSpot(d.sqrt, d.mon, tradeQty(d.qty, d.spent, d.sqrt, d.mon));
          mark = atFair > 0n ? atFair : d.spent;
        } else if (midOk) {
          mark = (d.spent * mid) / 10_000n;
        } else {
          mark = d.spent;
        }
      }
      if (mark > hi || (mark > 0n && mark * 2n < d.spent)) mark = d.spent;
      out[d.id] = mark;
    }
  }
  return out;
}

const MULTICALL3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';
const spotReaders = new Map<string, PublicClient>();

/** Slot0 reads that skip the desk's shared RPC gate, so quotes cannot stall the price. */
export function directSpotReader(chainId: number, rpc: string): PublicClient {
  const key = `${chainId}:${rpc}`;
  const hit = spotReaders.get(key);
  if (hit) return hit;
  const chain = {
    id: chainId,
    name: 'Monad',
    nativeCurrency: { name: 'MON', symbol: 'MON', decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
    contracts: { multicall3: { address: MULTICALL3 } },
  };
  const c = createPublicClient({
    chain,
    batch: { multicall: { batchSize: 8, wait: 8 } },
    transport: http(rpc, { batch: false, retryCount: 0, timeout: 1_200 }),
  });
  spotReaders.set(key, c);
  return c;
}

const quoteReaders = new Map<string, PublicClient>();

/** One swap quote, off the shared gate, so a busy book cannot leave the button on Quoting. */
export function directQuoteReader(chainId: number, rpc: string): PublicClient {
  const key = `${chainId}:${rpc}`;
  const hit = quoteReaders.get(key);
  if (hit) return hit;
  const chain = {
    id: chainId,
    name: 'Monad',
    nativeCurrency: { name: 'MON', symbol: 'MON', decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
    contracts: { multicall3: { address: MULTICALL3 } },
  };
  const c = createPublicClient({
    chain,
    transport: http(rpc, { batch: false, retryCount: 0, timeout: 4_000 }),
  });
  quoteReaders.set(key, c);
  return c;
}

export type Spot = { sqrt: bigint; mon: boolean };
const spotMem = new Map<string, Spot>();

/** Last pool price already read for this symbol. A close uses it and does not wait on another quote. */
export function spotNow(symbol: string): Spot | null {
  return spotMem.get(symbol) ?? null;
}

/** Pool price for each symbol. Cheap enough to read several times a second. */
export async function readSpots(pub: PublicClient, symbols: string[]): Promise<Record<string, Spot>> {
  const out: Record<string, Spot> = {};
  await Promise.all([...new Set(symbols)].map(async s => {
    const a = assetBy(s);
    if (!a) return;
    try {
      const slot = await pub.readContract({ address: a.pool, abi: slot0Abi, functionName: 'slot0' }) as readonly [bigint, ...unknown[]];
      if (slot[0] > 0n) {
        const spot = { sqrt: slot[0], mon: a.token0IsMon };
        out[s] = spot;
        spotMem.set(s, spot);
      }
    } catch { /* the last quote still stands */ }
  }));
  return out;
}

/**
 * Move a sell quote with the pool. Same pool, so the ratio of the two sqrt prices is the price change.
 * token0 = MON means a higher sqrt is a cheaper asset, so the ratio is inverted.
 */
export function scaleQuote(back: bigint, sqrtThen: bigint, sqrtNow: bigint, token0IsMon: boolean): bigint {
  if (back === 0n || sqrtThen <= 0n || sqrtNow <= 0n || sqrtThen === sqrtNow) return back;
  const num = token0IsMon ? sqrtThen : sqrtNow;
  const den = token0IsMon ? sqrtNow : sqrtThen;
  return (back * num * num) / (den * den);
}
