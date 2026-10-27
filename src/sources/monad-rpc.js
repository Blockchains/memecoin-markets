// Monad (chain 143) real-time DEX data straight from JSON-RPC: new pools (factory PoolCreated / PairCreated
// logs) and swaps (Uniswap v3 / PancakeSwap v3 Swap logs). Uses eth_getLogs over 100-block windows sent as
// ONE JSON-RPC batch, eth_subscribe("logs") over WSS for the live tip, and parses QuickNode Streams webhook
// batches (dataset "logs") with signature verification. Zero dependencies, browser + Node 20.
// The RPC URL is a parameter: public rpc.monad.xyz by default; a server (or CI secret) may pass a QuickNode URL.
// Read-only: nothing here signs or sends a transaction.

export const MONAD_CHAIN_ID = 143;
export const PUBLIC_RPC = 'https://rpc.monad.xyz';
export const PUBLIC_RPCS = ['https://rpc.monad.xyz', 'https://rpc2.monad.xyz', 'https://rpc3.monad.xyz'];
export const PUBLIC_WSS = 'wss://rpc.monad.xyz';
export const EXPLORER = 'https://monadvision.com';
/** Public RPC caps eth_getLogs at a 100-block range. */
export const WINDOW = 100;

export const TOPICS = {
  v3PoolCreated: '0x783cca1c0412dd0d695e784568c96da2e9c22ff989357a2e8b1d9b2b4e6b7118',
  v2PairCreated: '0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9',
  uniV3Swap: '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67',
  pcsV3Swap: '0x19b47279256b2a23a1665c810c8d55a1758940ee09377d4f8d26497a3577dc83',
};
export const FACTORIES = [
  { dex: 'pancakeswap-v3', kind: 'v3', address: '0x0bfbcf9fa4f9c56b0f40a671ad40e0805a091865' },
  { dex: 'uniswap-v3', kind: 'v3', address: '0x204faca1764b154221e35c0d20abb3c525710498' },
  { dex: 'uniswap-v2', kind: 'v2', address: '0x182a927119d56008d921126764bf884221b10f59' },
];
export const KNOWN = {
  '0x3bd359c1119da7da1d913d1c4d2b7c461115433a': { symbol: 'WMON', decimals: 18 },
  '0x754704bc059f8c67012fed69bc8a327a5aafb603': { symbol: 'USDC', decimals: 6 },
  '0xee8c0e9f1bffb4eb878d8f15f368a02a35481242': { symbol: 'WETH', decimals: 18 },
  '0x0555e30da8f98308edb960aa94c0db47230d2b9c': { symbol: 'WBTC', decimals: 8 },
};

const hex = (n) => '0x' + Math.max(0, Math.floor(n)).toString(16);
const num = (h) => (h ? Number.parseInt(h, 16) : null);
const addrOfTopic = (t) => (t ? '0x' + t.slice(-40).toLowerCase() : null);
const word = (data, i) => (data || '0x').slice(2 + i * 64, 2 + (i + 1) * 64);
const int256 = (w) => { if (!w) return 0n; const v = BigInt('0x' + w); return v >= 1n << 255n ? v - (1n << 256n) : v; };

/** POST a JSON-RPC body (single or batch) to url. Never logs the URL (it may carry a token). */
export async function rpcPost(url, body, { timeoutMs = 12000, fetchImpl = globalThis.fetch } = {}) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl?.signal });
    if (!r.ok) throw new Error(`rpc http ${r.status}`);
    return await r.json();
  } finally { if (t) clearTimeout(t); }
}
export async function rpc(url, method, params = [], opts) {
  const j = await rpcPost(url, { jsonrpc: '2.0', id: 1, method, params }, opts);
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
/** One HTTP request carrying many calls; results come back in call order (null for a failed call). */
export async function batch(url, calls, opts) {
  if (!calls.length) return [];
  const j = await rpcPost(url, calls.map((c, i) => ({ jsonrpc: '2.0', id: i + 1, method: c.method, params: c.params })), opts);
  const arr = Array.isArray(j) ? j : [j];
  const by = new Map(arr.map((x) => [x.id, x]));
  return calls.map((_, i) => { const x = by.get(i + 1); return x && !x.error ? x.result : null; });
}
/** Try each URL in turn. */
export async function withFallback(urls, fn) {
  let last;
  for (const u of urls.filter(Boolean)) { try { return { value: await fn(u), url: u }; } catch (e) { last = e; } }
  throw last ?? new Error('no rpc');
}

/** eth_getLogs over [head-blocks, head] split into WINDOW-sized ranges, all in one batch. */
export async function getLogsBatched(url, filter, { blocks = 1000, head, window = WINDOW, maxBatch = 50, opts } = {}) {
  const tip = head ?? num(await rpc(url, 'eth_blockNumber', [], opts));
  const from = Math.max(0, tip - blocks + 1);
  const calls = [];
  for (let s = from; s <= tip; s += window) calls.push({ method: 'eth_getLogs', params: [{ ...filter, fromBlock: hex(s), toBlock: hex(Math.min(tip, s + window - 1)) }] });
  const res = [];
  for (let i = 0; i < calls.length; i += maxBatch) res.push(...await batch(url, calls.slice(i, i + maxBatch), opts).catch(() => calls.slice(i, i + maxBatch).map(() => null)));
  const logs = res.flatMap((r) => (Array.isArray(r) ? r : []));
  return { head: tip, from, windows: calls.length, failed: res.filter((r) => r == null).length, logs };
}

export function parsePoolLog(log) {
  const t = log.topics || [];
  const a = String(log.address).toLowerCase();
  // Known factories are labelled; any other contract emitting the canonical event is reported as an unlabelled factory.
  const f = FACTORIES.find((x) => x.address === a) ?? { dex: 'other', kind: t[0] === TOPICS.v2PairCreated ? 'v2' : 'v3', address: a };
  const base = { chainId: MONAD_CHAIN_ID, dex: f.dex, factory: f.address, token0: addrOfTopic(t[1]), token1: addrOfTopic(t[2]), block: num(log.blockNumber), tx: log.transactionHash, timestamp: num(log.blockTimestamp) };
  if (t[0] === TOPICS.v3PoolCreated && f.kind === 'v3') return { ...base, fee: num(t[3]), pool: '0x' + word(log.data, 1).slice(24), source: 'eth_getLogs PoolCreated' };
  if (t[0] === TOPICS.v2PairCreated && f.kind === 'v2') return { ...base, fee: 3000, pool: '0x' + word(log.data, 0).slice(24), source: 'eth_getLogs PairCreated' };
  return null;
}
export function parseSwapLog(log) {
  const t = log.topics || [];
  if (t[0] !== TOPICS.uniV3Swap && t[0] !== TOPICS.pcsV3Swap) return null;
  return {
    chainId: MONAD_CHAIN_ID, dex: t[0] === TOPICS.pcsV3Swap ? 'pancakeswap-v3' : 'uniswap-v3', pool: String(log.address).toLowerCase(),
    sender: addrOfTopic(t[1]), recipient: addrOfTopic(t[2]),
    amount0: int256(word(log.data, 0)).toString(), amount1: int256(word(log.data, 1)).toString(),
    sqrtPriceX96: BigInt('0x' + (word(log.data, 2) || '0')).toString(), tick: Number(int256(word(log.data, 4))),
    block: num(log.blockNumber), tx: log.transactionHash, logIndex: num(log.logIndex), timestamp: num(log.blockTimestamp), removed: !!log.removed,
  };
}
const label = (a) => KNOWN[a]?.symbol ?? null;
const decorate = (p) => ({ ...p, symbol0: label(p.token0), symbol1: label(p.token1), url: `${EXPLORER}/address/${p.pool}` });

/** New pools on the Monad factories over the last `blocks` blocks (newest first). */
export async function newPairs({ url = PUBLIC_RPC, blocks = 2000, head, window = WINDOW, knownOnly = false, opts } = {}) {
  const r = await getLogsBatched(url, { ...(knownOnly ? { address: FACTORIES.map((f) => f.address) } : {}), topics: [[TOPICS.v3PoolCreated, TOPICS.v2PairCreated]] }, { blocks, head, window, opts });
  const pairs = r.logs.map(parsePoolLog).filter(Boolean).map(decorate).sort((a, b) => b.block - a.block);
  return { chainId: MONAD_CHAIN_ID, head: r.head, fromBlock: r.from, windows: r.windows, failedWindows: r.failed, count: pairs.length, pairs };
}
/** Recent v3 swaps (all pools, or the given pool addresses), newest first. */
export async function recentSwaps({ url = PUBLIC_RPC, blocks = 300, pools, limit = 200, head, window = WINDOW, opts } = {}) {
  const filter = { topics: [[TOPICS.uniV3Swap, TOPICS.pcsV3Swap]] };
  if (pools?.length) filter.address = pools.map((p) => p.toLowerCase());
  const r = await getLogsBatched(url, filter, { blocks, head, window, opts });
  const swaps = r.logs.map(parseSwapLog).filter(Boolean).sort((a, b) => b.block - a.block || b.logIndex - a.logIndex);
  const perPool = {};
  for (const s of swaps) perPool[s.pool] = (perPool[s.pool] || 0) + 1;
  const busiest = Object.entries(perPool).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([pool, swaps]) => ({ pool, swaps, url: `${EXPLORER}/address/${pool}` }));
  return { chainId: MONAD_CHAIN_ID, head: r.head, fromBlock: r.from, windows: r.windows, failedWindows: r.failed, count: swaps.length, busiest, swaps: swaps.slice(0, limit) };
}

/**
 * Live tip over WSS: eth_subscribe("logs") for new pools and swaps. Calls onEvent({ type: 'pair'|'swap', ... }).
 * Returns stop(). Falls back to nothing (caller polls) when WebSocket is unavailable or closes.
 */
export function watchLive(wssUrl = PUBLIC_WSS, onEvent, { onState } = {}) {
  const WS = globalThis.WebSocket;
  if (!WS) { onState?.('unavailable'); return () => {}; }
  let ws; let stopped = false;
  try { ws = new WS(wssUrl); } catch { onState?.('unavailable'); return () => {}; }
  const subs = new Map();
  ws.onopen = () => {
    onState?.('open');
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_subscribe', params: ['logs', { topics: [[TOPICS.v3PoolCreated, TOPICS.v2PairCreated]] }] }));
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_subscribe', params: ['logs', { topics: [[TOPICS.uniV3Swap, TOPICS.pcsV3Swap]] }] }));
  };
  ws.onmessage = (m) => {
    let j; try { j = JSON.parse(typeof m.data === 'string' ? m.data : String(m.data)); } catch { return; }
    if (j.id === 1 || j.id === 2) { if (j.result) subs.set(j.result, j.id === 1 ? 'pair' : 'swap'); return; }
    const kind = subs.get(j.params?.subscription); const log = j.params?.result;
    if (!kind || !log) return;
    const ev = kind === 'pair' ? parsePoolLog(log) : parseSwapLog(log);
    if (ev) onEvent({ type: kind, ...(kind === 'pair' ? decorate(ev) : ev) });
  };
  ws.onerror = () => onState?.('error');
  ws.onclose = () => { if (!stopped) onState?.('closed'); };
  return () => { stopped = true; try { ws.close(); } catch { /* closed */ } };
}

/** Parse a QuickNode Streams "logs" delivery (array of blocks of logs, or a flat array) into pairs + swaps. */
export function parseStreamsLogs(payload) {
  const flat = [];
  const walk = (x) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { if (x.topics && x.address) flat.push(x); else if (Array.isArray(x.data)) walk(x.data); else if (Array.isArray(x.logs)) walk(x.logs); } };
  walk(payload);
  const pairs = []; const swaps = [];
  for (const l of flat) { const p = parsePoolLog(l); if (p) { pairs.push(decorate(p)); continue; } const s = parseSwapLog(l); if (s) swaps.push(s); }
  return { logs: flat.length, pairs, swaps };
}
/** QuickNode Streams signature: hex HMAC-SHA256(secret, nonce + timestamp + rawBody). WebCrypto, so it runs anywhere. */
export async function verifyStreamsSignature({ secret, nonce, timestamp, body, signature }) {
  if (!secret || !nonce || !timestamp || !signature) return false;
  const subtle = globalThis.crypto?.subtle; if (!subtle) return false;
  const enc = new TextEncoder();
  const key = await subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await subtle.sign('HMAC', key, enc.encode(String(nonce) + String(timestamp) + body)));
  const hexMac = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  const a = hexMac; const b = String(signature).toLowerCase().replace(/^0x/, '');
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
