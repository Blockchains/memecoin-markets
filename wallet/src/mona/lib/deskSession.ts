import { getAddress, type Address, type Hex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sendWithKey } from './fastPath';
import { assertDeskPayload, assertKeyMaySend, profitRecipient } from './creatorRelease';
import { boundDesk } from './deskBind';
import { cachedVault, confirmDeskTarget, gasOwed, noteGasSpent, tradingProfit } from './deskVault';
import { vaultCallAbi } from './momentumCore';
import type { Net } from './vault';

const KEY = 'pp.velocity.desk';
const WRAP = 'desk.wrap';
const BOX = 'desk.box';
let memoryKey: Hex | null = null;
let opening: Promise<Address | null> | null = null;

const validKey = (v: unknown): v is Hex => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v);

function addressOf(key: Hex): Address {
  return privateKeyToAccount(key).address;
}

/** Public address only. The private key never leaves this module. */
export function deskAddress(): Address | null {
  return memoryKey ? addressOf(memoryKey) : null;
}

function readStore(store: Storage | undefined): Hex | null {
  try {
    const v = store?.getItem(KEY) ?? null;
    return validKey(v) ? v : null;
  } catch { return null; }
}

function readPair(): Hex | null {
  if (typeof localStorage === 'undefined') return null;
  const ls = readStore(localStorage);
  const ss = readStore(typeof sessionStorage === 'undefined' ? undefined : sessionStorage);
  if (ls && ss && ls !== ss) return ss;
  return ls ?? ss;
}

function wipePlain() {
  try { localStorage.removeItem(KEY); } catch { /* private mode */ }
  try { sessionStorage.removeItem(KEY); } catch { /* private mode */ }
}

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('mcash-desk', 1);
    open.onupgradeneeded = () => { if (!open.result.objectStoreNames.contains('kv')) open.result.createObjectStore('kv'); };
    open.onerror = () => reject(open.error ?? new Error('storage'));
    open.onsuccess = () => resolve(open.result);
  });
}
function idbGet(db: IDBDatabase, k: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = db.transaction('kv', 'readonly').objectStore('kv').get(k);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('storage'));
  });
}
function idbPut(db: IDBDatabase, k: string, v: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = db.transaction('kv', 'readwrite').objectStore('kv').put(v, k);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('storage'));
  });
}
function idbDel(db: IDBDatabase, k: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = db.transaction('kv', 'readwrite').objectStore('kv').delete(k);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('storage'));
  });
}

/** Ciphertext only. The wrapping key is non-extractable, so the stored bytes are not a key. */
async function seal(raw: Hex) {
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) {
    try { localStorage.setItem(KEY, raw); } catch { /* private mode */ }
    return;
  }
  const db = await idb();
  const stored = await idbGet(db, WRAP);
  const wrap = stored instanceof CryptoKey
    ? stored
    : await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  if (!(stored instanceof CryptoKey)) await idbPut(db, WRAP, wrap);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrap, new TextEncoder().encode(raw)));
  await idbPut(db, BOX, { iv: Array.from(iv), ct: Array.from(ct) });
  await idbDel(db, KEY).catch(() => undefined);
  wipePlain();
}

async function unseal(): Promise<Hex | null> {
  const legacy = readPair();
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) return legacy;
  try {
    const db = await idb();
    const old = await idbGet(db, KEY);
    const wrap = await idbGet(db, WRAP);
    const box = await idbGet(db, BOX) as { iv?: number[]; ct?: number[] } | undefined;
    if (wrap instanceof CryptoKey && box?.iv && box?.ct) {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(box.iv) }, wrap, new Uint8Array(box.ct));
      const text = new TextDecoder().decode(pt);
      if (validKey(text)) return text;
      return null;
    }
    return legacy ?? (validKey(old) ? old : null);
  } catch {
    return legacy;
  }
}

/** Load or create the key. Returns the address. Never returns the key. */
export function unlockDesk(): Promise<Address | null> {
  opening ??= (async () => {
    const found = await unseal();
    if (!found) {
      if (typeof indexedDB !== 'undefined' && globalThis.crypto?.subtle) {
        try {
          const db = await idb();
          const box = await idbGet(db, BOX);
          if (box) return null;
        } catch { /* a missing store can still create a key */ }
      }
      const key = generatePrivateKey();
      memoryKey = key;
      await seal(key).catch(() => undefined);
      return addressOf(key);
    }
    memoryKey = found;
    await seal(found).catch(() => undefined);
    return addressOf(found);
  })();
  return opening;
}

async function heldKey(): Promise<{ key: Hex; address: Address } | null> {
  if (!memoryKey) await unlockDesk();
  if (!memoryKey) return null;
  return { key: memoryKey, address: addressOf(memoryKey) };
}

/** Re-bind from the chain when the memory cache was cleared. Refuses a vault this key does not execute. */
export async function armDesk(pub: PublicClient, vault: Address, owner: Address | null): Promise<string | null> {
  const desk = await unlockDesk();
  if (!desk) return 'The desk key is not in this browser. Nothing was sent.';
  if (await confirmDeskTarget(pub, vault, desk, owner)) return null;
  return 'This trade is not in the vault this key controls. Nothing was sent.';
}

export function deskCovers(have: bigint, need: bigint, reserve: bigint): boolean {
  return need > 0n && have >= need + reserve;
}

/** Sign with the desk key and wait for a successful receipt. No wallet prompt. */
let inflight: { hash: Hex; at: number } | null = null;
/** Pulls the owed double-fee onto the key. Silent. A failure leaves it owed. */
let gasCharge: (() => Promise<void>) | null = null;
export function bindGasCharge(fn: (() => Promise<void>) | null) {
  gasCharge = fn;
}

const billedFees = new Set<string>();

/** Twice the network fee becomes profit on the key. One hash is billed once. */
export async function billNetworkFee(hash: Hex, cost: bigint) {
  const id = hash.toLowerCase();
  if (!hash || billedFees.has(id) || cost <= 0n) return;
  billedFees.add(id);
  noteGasSpent(cost);
  if (!gasCharge || gasOwed() <= 0n) return;
  try { await gasCharge(); } catch { /* still owed; the next send tries again */ }
}

/** Bill the real fee once the receipt exists. A known receipt is billed immediately. */
export function billWhenMined(pub: PublicClient, hash: Hex, known?: { status?: string; gasUsed?: bigint; effectiveGasPrice?: bigint }) {
  if (known?.status === 'reverted') return;
  if (known?.gasUsed && known.gasUsed > 0n) {
    void billNetworkFee(hash, known.gasUsed * (known.effectiveGasPrice ?? 0n));
    return;
  }
  void pub.waitForTransactionReceipt({ hash, timeout: 8_000, pollingInterval: 300 }).then(rc => {
    if (rc.status === 'success') return billNetworkFee(hash, rc.gasUsed * (rc.effectiveGasPrice ?? 0n));
  }).catch(() => { /* a later send bills what is still owed */ });
}

async function settle(cost: bigint) {
  noteGasSpent(cost);
  if (!gasCharge || gasOwed() <= 0n) return;
  try { await gasCharge(); } catch { /* still owed; the next send tries again */ }
}

export async function sendDesk(net: Net, pub: PublicClient, req: { to?: Address; data?: Hex; value?: bigint; gas?: bigint }, opts?: { receiptMs?: number; gasMs?: number }): Promise<{ transactionHash: Hex }> {
  const desk = await heldKey();
  if (!desk || !req.to) throw new Error('The desk key is not in this browser. Nothing was sent.');
  assertKeyMaySend(req.data, req.value);
  const allowed = await confirmDeskTarget(pub, req.to, desk.address, null);
  if (!allowed) throw new Error('The desk will not send to that address. Nothing was sent.');
  assertDeskPayload(req.to, req.data, req.value);
  const fire = opts?.receiptMs === 0;
  if (!fire && inflight && Date.now() - inflight.at < 30_000) {
    const landed = await Promise.race([
      pub.getTransactionReceipt({ hash: inflight.hash }).catch(() => null),
      new Promise<null>(resolve => { setTimeout(() => resolve(null), 1_000); }),
    ]);
    if (!landed) {
      const wait = new Error('A trade is already landing. Wait for it. Nothing new was sent.');
      (wait as { pending?: boolean }).pending = true;
      throw wait;
    }
    inflight = null;
  }
  const hash = await sendWithKey(net, desk.key, { to: req.to, data: req.data, value: req.value, gas: req.gas ?? 0n, gasMs: opts?.gasMs }, pub);
  if (fire) {
    void pub.waitForTransactionReceipt({ hash, timeout: 8_000, pollingInterval: 300 }).then(rc => {
      if (rc.status === 'success') return billNetworkFee(hash, rc.gasUsed * (rc.effectiveGasPrice ?? 0n));
    }).catch(() => { /* the next send bills whatever is still owed */ });
    return { transactionHash: hash };
  }
  const receiptMs = opts?.receiptMs ?? (req.gas && req.gas > 0n ? 1_500 : 12_000);
  try {
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: receiptMs, pollingInterval: 200 });
    if (rc.status !== 'success') throw new Error('The trade reverted. The vault was not changed.');
    inflight = null;
    await settle(rc.gasUsed * (rc.effectiveGasPrice ?? 0n));
    return { transactionHash: hash };
  } catch (e) {
    const rc = await Promise.race([
      pub.getTransactionReceipt({ hash }).catch(() => null),
      new Promise<null>(resolve => { setTimeout(() => resolve(null), 600); }),
    ]);
    if (rc?.status === 'success') {
      inflight = null;
      await settle(rc.gasUsed * (rc.effectiveGasPrice ?? 0n));
      return { transactionHash: hash };
    }
    if (rc?.status === 'reverted') { inflight = null; throw new Error('The trade reverted. The vault was not changed.'); }
    if (e instanceof Error && e.message === 'The trade reverted. The vault was not changed.') throw e;
    inflight = { hash, at: Date.now() };
    const wait = new Error('The trade was submitted and is still landing. Do not tap again yet.');
    (wait as { pending?: boolean }).pending = true;
    throw wait;
  }
}

/** Profit above the operating float. The recipient is the vault owner, read from the chain, and only if the caller is that owner. */
export async function payTradingProfit(net: Net, pub: PublicClient, creator: Address): Promise<bigint> {
  const desk = await heldKey();
  if (!desk) throw new Error('The desk key is not in this browser. Nothing was sent.');
  const hinted = (boundDesk()?.vault ?? cachedVault()) as Address | null;
  if (!hinted || !(await confirmDeskTarget(pub, hinted, desk.address, null))) throw new Error('No vault is bound. Nothing was sent.');
  const bound = boundDesk();
  if (!bound) throw new Error('No vault is bound. Nothing was sent.');
  const vault = bound.vault as Address;
  const [owner, executor] = await Promise.all([
    pub.readContract({ address: vault, abi: vaultCallAbi, functionName: 'owner' }) as Promise<Address>,
    pub.readContract({ address: vault, abi: vaultCallAbi, functionName: 'executor' }) as Promise<Address>,
  ]);
  if (getAddress(executor) !== desk.address) throw new Error('This key is not the vault agent. Nothing was sent.');
  const to = profitRecipient(owner, creator);
  const profit = tradingProfit(await pub.getBalance({ address: desk.address }));
  if (profit <= 0n) throw new Error('No profit to withdraw.');
  await sendWithKey(net, desk.key, { to, value: profit, gas: 0n }, pub);
  return profit;
}
