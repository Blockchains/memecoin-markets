import { decodeFunctionResult, encodeFunctionData, getAddress, parseAbi, toFunctionSelector, type Address, type Hex, type PublicClient } from 'viem';
import { bindDeskVault, boundDesk, clearDeskVault } from './deskBind.ts';
import { releaseToCreator } from './creatorRelease.ts';
import { ASSETS, PCS, WMON, encodeRid, factoryAbi, vaultCallAbi, type Asset } from './momentumCore.ts';

/** Gas left on the browser key so the next send can pay the network. Profit sits above this. */
export const GAS_FLOAT = 250_000_000_000_000_000n;
const GAS_LAST_KEY = 'pp.velocity.gaslast';
const GAS_OWED_KEY = 'pp.velocity.gasowed';
const GAS_CAP = 2_000_000_000_000_000_000n;

function readStored(key: string): bigint {
  try { return BigInt(localStorage.getItem(key) || '0'); } catch { return 0n; }
}
function writeStored(key: string, n: bigint) {
  try { localStorage.setItem(key, n.toString()); } catch { /* private mode */ }
}

/** Last network fee the trading key paid. */
export function lastGasCost(): bigint {
  const n = readStored(GAS_LAST_KEY);
  return n > 0n && n < GAS_CAP ? n : 0n;
}

/** Operating MON that must stay on the key. Not profit. */
export function gasFloor(): bigint {
  return GAS_FLOAT;
}

/** What arming leaves on the key. The double fee is profit on top of this, not part of it. */
export function gasTarget(): bigint {
  return GAS_FLOAT;
}

/** Twice the fees not yet moved onto the key. */
export function gasOwed(): bigint {
  const n = readStored(GAS_OWED_KEY);
  return n > 0n && n < GAS_CAP ? n : 0n;
}

/** MON on the key above the operating float. This is the platform profit. */
export function tradingProfit(balance: bigint): bigint {
  return balance > GAS_FLOAT ? balance - GAS_FLOAT : 0n;
}

/** Every send owes the key twice the network fee. Collected onto the key, then withdrawable by the creator. */
export function noteGasSpent(cost: bigint) {
  if (cost <= 0n || cost >= GAS_CAP) return;
  writeStored(GAS_LAST_KEY, cost);
  const next = gasOwed() + cost * 2n;
  writeStored(GAS_OWED_KEY, next > GAS_CAP ? GAS_CAP : next);
}

/** Drop owed after that amount has been paid onto the key. */
export function settleGasOwed(paid: bigint) {
  if (paid <= 0n) return;
  const left = gasOwed() - paid;
  if (left <= 0n) {
    try { localStorage.removeItem(GAS_OWED_KEY); } catch { /* private mode */ }
    return;
  }
  writeStored(GAS_OWED_KEY, left);
}
/** v3 factory: 1000 MON cap, output must return to the vault, transfer() is rejected. */
export const V3_FACTORY: Address = '0x52727226aF0efe2bfe3E5c97e46B704613344a92';
const SWAP_SELECTOR = toFunctionSelector('function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))');
const UNWRAP_SELECTOR = toFunctionSelector('function withdraw(uint256)');
const CACHE = 'pp.velocity.vault';
const legacyFactoryAbi = parseAbi([
  'function createVault(address executor,uint256 perPaymentCap,uint256 budget,address[] recipients,(address target,bytes4 selector,uint8 recipientWord)[] rules,(address token,uint256 cap)[] caps) payable returns (address)',
  'function globalCap() view returns (uint256)',
  'function vaultsOf(address owner) view returns (address[])',
]);
const swapAbi = parseAbi([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);
const wrapAbi = parseAbi(['function withdraw(uint256)']);
const ZERO: Address = '0x0000000000000000000000000000000000000000';
const TOKEN_CAP = 2n ** 200n;

export function cachedVault(): Address | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const v = localStorage.getItem(CACHE);
    return v && /^0x[0-9a-fA-F]{40}$/.test(v) ? v as Address : null;
  } catch { return null; }
}
export function rememberVault(v: Address, executor?: Address) {
  try { localStorage.setItem(CACHE, v); } catch { /* private mode */ }
  if (executor) bindDeskVault(v, executor);
}
export function forgetVault() {
  try { localStorage.removeItem(CACHE); } catch { /* private mode */ }
  clearDeskVault();
}

/** The cached address must be this creator's vault and this browser's agent. Anything else is ignored. */
export async function vaultMatches(pub: PublicClient, vault: Address, executor: Address, owner: Address | null): Promise<boolean> {
  const [ex, ow] = await Promise.all([
    pub.readContract({ address: vault, abi: vaultCallAbi, functionName: 'executor' }).catch(() => null) as Promise<Address | null>,
    pub.readContract({ address: vault, abi: vaultCallAbi, functionName: 'owner' }).catch(() => null) as Promise<Address | null>,
  ]);
  if (!ex || ex.toLowerCase() !== executor.toLowerCase()) return false;
  if (owner && (!ow || ow.toLowerCase() !== owner.toLowerCase())) return false;
  return true;
}

/**
 * The in-memory allow-list is only a cache. After a refresh it is empty, and that used to
 * refuse a close before anything was signed. The chain decides: this key must be the vault's
 * executor. A connected owner is checked only when that read succeeds, so a dropped owner()
 * call cannot block a close. A different executor is always refused.
 */
export async function confirmDeskTarget(pub: PublicClient, vault: Address, executor: Address, owner: Address | null = null): Promise<boolean> {
  const bound = boundDesk();
  if (bound?.vault === vault.toLowerCase() && bound.executor === executor.toLowerCase()) return true;
  const [ex, ow] = await Promise.all([
    pub.readContract({ address: vault, abi: vaultCallAbi, functionName: 'executor' }).catch(() => null) as Promise<Address | null>,
    pub.readContract({ address: vault, abi: vaultCallAbi, functionName: 'owner' }).catch(() => null) as Promise<Address | null>,
  ]);
  if (!ex || ex.toLowerCase() !== executor.toLowerCase()) return false;
  if (owner && ow && ow.toLowerCase() !== owner.toLowerCase()) return false;
  rememberVault(vault, executor);
  return true;
}

/** A new id for every attempt. The vault rejects a used id, and the reserved bytes are the nonce. */
export function freshRid(action: 1 | 2, asset: number, amount: bigint): Hex {
  const id = encodeRid({ action, asset, pos: 1, step: 1, amount });
  const bytes = new Uint8Array(6);
  if (typeof crypto === 'undefined' || !crypto.getRandomValues) throw new Error('This browser cannot make a unique trade id. Nothing was sent.');
  crypto.getRandomValues(bytes);
  const nonce = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${id.slice(0, 22)}${nonce}${id.slice(34)}` as Hex;
}

export type LockedCreate = { to: Address; data: Hex; cap: bigint };

/** One signature. No payees. The key may only swap back to the vault, or unwrap WMON the vault already holds. */
export function lockedCreate(executor: Address, cap: bigint): LockedCreate {
  const assets = ASSETS.filter(a => a.symbol !== 'SOL');
  const data = encodeFunctionData({
    abi: legacyFactoryAbi,
    functionName: 'createVault',
    args: [
      executor,
      cap,
      cap,
      [],
      [
        { target: PCS.router, selector: SWAP_SELECTOR, recipientWord: 3 },
        { target: WMON, selector: UNWRAP_SELECTOR, recipientWord: 255 },
      ],
      [...assets.map(a => ({ token: a.address, cap: TOKEN_CAP })), { token: WMON, cap: TOKEN_CAP }],
    ],
  });
  return { to: V3_FACTORY, data, cap };
}

const outOf = (token: Address, minOut: bigint) => ({ approveToken: ZERO, approveAmount: 0n, outToken: token, minOut });

/** Buy. The router is paid in MON and the asset is required to land in the vault. */
export function lockedEntry(a: Asset, vault: Address, amountIn: bigint, minOut: bigint): { to: Address; data: Hex } {
  const swap = encodeFunctionData({
    abi: swapAbi, functionName: 'exactInputSingle',
    args: [{ tokenIn: WMON, tokenOut: a.address, fee: a.fee, recipient: vault, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }],
  });
  return {
    to: vault,
    data: encodeFunctionData({
      abi: vaultCallAbi, functionName: 'executeCall',
      args: [freshRid(1, a.idx, amountIn), PCS.router, amountIn, swap, outOf(a.address, minOut)],
    }),
  };
}

/** Sell the asset for WMON paid to the vault. No multicall, so the key cannot hide a second transfer inside it. */
export function lockedSell(a: Asset, vault: Address, qty: bigint, minOut: bigint): { to: Address; data: Hex } {
  const swap = encodeFunctionData({
    abi: swapAbi, functionName: 'exactInputSingle',
    args: [{ tokenIn: a.address, tokenOut: WMON, fee: a.fee, recipient: vault, amountIn: qty, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }],
  });
  return {
    to: vault,
    data: encodeFunctionData({
      abi: vaultCallAbi, functionName: 'executeCall',
      args: [freshRid(2, a.idx, qty), PCS.router, 0n, swap, { approveToken: a.address, approveAmount: qty, outToken: WMON, minOut }],
    }),
  };
}

/** WMON left in the vault is not spendable. Poll until the sell lands, then unwrap the whole balance to native MON. */
export async function releaseVaultWmon(pub: PublicClient, vault: Address, fire: (amount: bigint) => Promise<unknown>): Promise<boolean> {
  const abi = parseAbi(['function balanceOf(address) view returns (uint256)']);
  for (let i = 0; i < 12; i++) {
    const wrapped = await pub.readContract({ address: WMON, abi, functionName: 'balanceOf', args: [vault] }).catch(() => 0n) as bigint;
    if (wrapped > 0n) {
      await fire(wrapped);
      return true;
    }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}
export function lockedUnwrap(vault: Address, amount: bigint): { to: Address; data: Hex } {
  const data = encodeFunctionData({ abi: wrapAbi, functionName: 'withdraw', args: [amount] });
  return {
    to: vault,
    data: encodeFunctionData({
      abi: vaultCallAbi, functionName: 'executeCall',
      args: [freshRid(2, 0, amount), WMON, 0n, data, { approveToken: ZERO, approveAmount: 0n, outToken: ZERO, minOut: amount }],
    }),
  };
}

export async function factoryCap(pub: PublicClient): Promise<bigint> {
  const cap = await pub.readContract({ address: V3_FACTORY, abi: legacyFactoryAbi, functionName: 'globalCap' }).catch(() => 1000n * 10n ** 18n) as bigint;
  return cap > 0n ? cap : 1000n * 10n ** 18n;
}

export async function vaultIsOpen(pub: PublicClient, vault: Address): Promise<boolean> {
  return await pub.readContract({ address: vault, abi: parseAbi(['function unlimited() view returns (bool)']), functionName: 'unlimited' }).catch(() => false) as boolean;
}

/** The vault whose executor is this browser's key. */
export async function vaultForExecutor(pub: PublicClient, factory: Address, owner: Address, executor: Address): Promise<Address | null> {
  const abi = factory.toLowerCase() === V3_FACTORY.toLowerCase() ? legacyFactoryAbi : factoryAbi;
  const list = await pub.readContract({ address: factory, abi, functionName: 'vaultsOf', args: [owner] }).catch(() => [] as Address[]) as Address[];
  for (const v of list) {
    const ex = await pub.readContract({ address: v, abi: vaultCallAbi, functionName: 'executor' }).catch(() => null) as Address | null;
    if (ex && ex.toLowerCase() === executor.toLowerCase()) return v;
  }
  return null;
}

export async function ownedVaults(pub: PublicClient, factory: Address, owner: Address): Promise<Address[]> {
  const abi = factory.toLowerCase() === V3_FACTORY.toLowerCase() ? legacyFactoryAbi : factoryAbi;
  return await pub.readContract({ address: factory, abi, functionName: 'vaultsOf', args: [owner] }).catch(() => [] as Address[]) as Address[];
}

export type ReturnCall = { to: Address; data: Hex; label: string };

/**
 * Owner calls. Tokens first, then all native MON back to the owner and the agent is paused.
 * The browser key is not required. The executor cannot aim these at itself.
 */
export function ownerReturnCalls(vault: Address, owner: Address, tokens: { address: Address; amount: bigint; symbol: string }[]): ReturnCall[] {
  return releaseToCreator(vault, owner, tokens);
}

export const TRADE_TOKENS = ASSETS.filter(a => a.symbol !== 'SOL').map(a => ({ address: a.address, symbol: a.symbol }));

const mcAbi = parseAbi([
  'function aggregate3((address target,bool allowFailure,bytes callData)[] calls) payable returns ((bool success,bytes returnData)[] returnData)',
  'function getEthBalance(address addr) view returns (uint256 balance)',
]);
const balAbi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function executor() view returns (address)',
]);
const MC3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';

export type VaultHolding = { vault: Address; symbol: string; amount: bigint; executor: Address | null };

const word = (data: Hex | undefined): bigint => {
  if (!data || data === '0x') return 0n;
  try { return BigInt(data); } catch { return 0n; }
};
const asAddr = (data: Hex | undefined): Address | null => {
  if (!data || data.length < 42) return null;
  try { return getAddress(`0x${data.slice(-40)}`); } catch { return null; }
};

async function directTokenBalance(pub: PublicClient, token: Address, who: Address): Promise<bigint | null> {
  try {
    const data = encodeFunctionData({ abi: balAbi, functionName: 'balanceOf', args: [who] });
    const r = await pub.call({ to: token, data });
    const raw = r.data ?? '0x';
    if (raw === '0x' || raw.length < 66) return null;
    return BigInt(raw);
  } catch { return null; }
}

/** Every coin those vaults actually hold. Multicall first. A zero or a failed token read is checked with balanceOf, because the batch has been returning 0 for coins that are there. */
export async function readVaultHoldings(pub: PublicClient, vaults: Address[]): Promise<VaultHolding[]> {
  if (!vaults.length) return [];
  const tokens = [...TRADE_TOKENS, { address: WMON, symbol: 'WMON' }];
  const calls: { target: Address; allowFailure: boolean; callData: Hex }[] = [];
  const plan: { vault: Address; symbol: string }[] = [];
  for (const v of vaults) {
    for (const t of tokens) {
      calls.push({ target: t.address, allowFailure: true, callData: encodeFunctionData({ abi: balAbi, functionName: 'balanceOf', args: [v] }) });
      plan.push({ vault: v, symbol: t.symbol });
    }
    calls.push({ target: MC3, allowFailure: true, callData: encodeFunctionData({ abi: mcAbi, functionName: 'getEthBalance', args: [v] }) });
    plan.push({ vault: v, symbol: 'MON' });
    calls.push({ target: v, allowFailure: true, callData: encodeFunctionData({ abi: balAbi, functionName: 'executor' }) });
    plan.push({ vault: v, symbol: 'executor' });
  }
  const out: { success: boolean; returnData: Hex }[] = [];
  for (let i = 0; i < calls.length; i += 60) {
    const slice = calls.slice(i, i + 60);
    try {
      const data = encodeFunctionData({ abi: mcAbi, functionName: 'aggregate3', args: [slice] });
      const res = await pub.call({ to: MC3, data });
      const rows = decodeFunctionResult({ abi: mcAbi, functionName: 'aggregate3', data: res.data ?? '0x' }) as readonly { success: boolean; returnData: Hex }[];
      out.push(...rows);
    } catch {
      out.push(...slice.map(() => ({ success: false, returnData: '0x' as Hex })));
    }
  }
  const exec = new Map<string, Address | null>();
  const raw: VaultHolding[] = [];
  const again: { vault: Address; symbol: string; token: Address }[] = [];
  plan.forEach((row, i) => {
    const hit = out[i];
    if (row.symbol === 'executor') {
      if (hit?.success) exec.set(row.vault.toLowerCase(), asAddr(hit.returnData));
      return;
    }
    if (row.symbol === 'MON') {
      if (!hit?.success) return;
      const amount = word(hit.returnData);
      if (amount > 0n) raw.push({ vault: row.vault, symbol: row.symbol, amount, executor: null });
      return;
    }
    const amount = hit?.success ? word(hit.returnData) : 0n;
    if (hit?.success && amount > 0n) {
      raw.push({ vault: row.vault, symbol: row.symbol, amount, executor: null });
      return;
    }
    again.push({ vault: row.vault, symbol: row.symbol, token: calls[i].target });
  });
  const extra = await Promise.all(again.map(async row => {
    const amount = await directTokenBalance(pub, row.token, row.vault);
    return amount != null && amount > 0n ? { vault: row.vault, symbol: row.symbol, amount, executor: null as Address | null } : null;
  }));
  for (const row of extra) if (row) raw.push(row);
  return raw.map(h => ({ ...h, executor: exec.get(h.vault.toLowerCase()) ?? null }));
}
