import { decodeFunctionData, encodeFunctionData, getAddress, parseAbi, toFunctionSelector, type Address, type Hex } from 'viem';
import { ASSETS, PCS, WMON } from './momentumCore.ts';

const ZERO: Address = '0x0000000000000000000000000000000000000000';
const ownerAbi = parseAbi([
  'function withdrawToken(address token,address to,uint256 amount)',
  'function emergencyWithdrawAll()',
  'function deposit() payable',
  'function executeCall(bytes32 requestId,address target,uint256 value,bytes data,(address approveToken,uint256 approveAmount,address outToken,uint256 minOut) o) returns (bytes)',
  'function withdraw(address to,uint256 amount)',
  'function transfer(address to,uint256 amount)',
  'function transferFrom(address from,address to,uint256 amount)',
]);

const DEPOSIT = toFunctionSelector('function deposit()');
const EXECUTE = toFunctionSelector('function executeCall(bytes32,address,uint256,bytes,(address,uint256,address,uint256))');
const RELEASE = new Set([
  toFunctionSelector('function withdraw(address,uint256)'),
  toFunctionSelector('function withdrawToken(address,address,uint256)'),
  toFunctionSelector('function emergencyWithdrawAll()'),
  toFunctionSelector('function transfer(address,uint256)'),
  toFunctionSelector('function transferFrom(address,address,uint256)'),
]);

export type ReleaseCall = { to: Address; data: Hex; label: string };

/**
 * The only outbound builder. Tokens go to the creator. MON uses emergencyWithdrawAll,
 * which has no address argument: the vault pays its owner.
 */
export function releaseToCreator(vault: Address, creator: Address, tokens: { address: Address; amount: bigint; symbol: string }[]): ReleaseCall[] {
  const who = getAddress(creator);
  if (who.toLowerCase() === ZERO) throw new Error('No creator on this vault. Nothing was sent.');
  const calls: ReleaseCall[] = [];
  for (const t of tokens) {
    if (t.amount <= 0n) continue;
    calls.push({
      to: vault,
      data: encodeFunctionData({ abi: ownerAbi, functionName: 'withdrawToken', args: [t.address, who, t.amount] }),
      label: `${t.symbol} to the creator`,
    });
  }
  calls.push({ to: vault, data: encodeFunctionData({ abi: ownerAbi, functionName: 'emergencyWithdrawAll' }), label: 'MON to the creator' });
  return calls;
}

const callAbi = parseAbi([
  'function executeCall(bytes32 requestId,address target,uint256 value,bytes data,(address approveToken,uint256 approveAmount,address outToken,uint256 minOut) o)',
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96))',
  'function withdraw(uint256)',
]);
const ROUTER = PCS.router.toLowerCase();
const WRAPPED = WMON.toLowerCase();
const KNOWN = new Set([WRAPPED, ...ASSETS.map(a => a.address.toLowerCase())]);

/**
 * The key may only deposit into its own vault, or swap/unwrap back into that same vault.
 * A zero minimum, a different recipient, or any other target is refused before it is signed.
 */
export function assertDeskPayload(vault: Address, data?: Hex, value?: bigint): void {
  assertKeyMaySend(data, value);
  const selector = (data ?? '0x').slice(0, 10).toLowerCase();
  if (selector === DEPOSIT.toLowerCase()) {
    if ((data ?? '').length !== 10) throw new Error('The key cannot send that deposit. Nothing was sent.');
    return;
  }
  const decoded = decodeFunctionData({ abi: callAbi, data: data as Hex });
  if (decoded.functionName !== 'executeCall') throw new Error('The key cannot call that. Nothing was sent.');
  const target = String(decoded.args[1]).toLowerCase();
  const inner = decoded.args[3] as Hex;
  const guard = decoded.args[4] as { approveToken: Address; approveAmount: bigint; minOut: bigint };
  const box = vault.toLowerCase();
  if (target === WRAPPED) {
    const w = decodeFunctionData({ abi: callAbi, data: inner });
    if (w.functionName !== 'withdraw' || (w.args[0] as bigint) <= 0n || guard.minOut <= 0n || guard.approveAmount !== 0n) {
      throw new Error('The unwrap is not safe. Nothing was sent.');
    }
    return;
  }
  if (target !== ROUTER) throw new Error('The key cannot call that contract. Nothing was sent.');
  const swap = decodeFunctionData({ abi: callAbi, data: inner });
  if (swap.functionName !== 'exactInputSingle') throw new Error('The key cannot call that. Nothing was sent.');
  const p = swap.args[0] as { tokenIn: Address; tokenOut: Address; recipient: Address; amountIn: bigint; amountOutMinimum: bigint };
  if (p.recipient.toLowerCase() !== box) throw new Error('The swap must pay the vault. Nothing was sent.');
  if (p.amountIn <= 0n || p.amountOutMinimum <= 0n || guard.minOut <= 0n) throw new Error('The swap has no minimum. Nothing was sent.');
  if (guard.minOut !== p.amountOutMinimum) throw new Error('The swap minimum does not match. Nothing was sent.');
  if (!KNOWN.has(p.tokenIn.toLowerCase()) || !KNOWN.has(p.tokenOut.toLowerCase())) throw new Error('The swap uses an unknown token. Nothing was sent.');
  if (guard.approveAmount > p.amountIn) throw new Error('The approval is larger than the swap. Nothing was sent.');
  if (p.tokenIn.toLowerCase() === WRAPPED && (decoded.args[2] as bigint) !== p.amountIn) throw new Error('The MON attached does not match the swap. Nothing was sent.');
  if (p.tokenIn.toLowerCase() !== WRAPPED && (decoded.args[2] as bigint) !== 0n) throw new Error('A sell cannot attach MON. Nothing was sent.');
}

/** Bare MON from the trading key may go only to the owner stored on the vault. */
export function profitRecipient(owner: Address, caller: Address): Address {
  const who = getAddress(owner);
  if (who === ZERO || who !== getAddress(caller)) throw new Error('Profit only returns to the creator. Nothing was sent.');
  return who;
}

/** The desk key may deposit or executeCall. It may not withdraw, transfer, or send bare MON. */
export function assertKeyMaySend(data?: Hex, value?: bigint): void {
  if (value && value > 0n && (!data || data === '0x')) throw new Error('The key cannot send MON. Nothing was sent.');
  const selector = (data ?? '0x').slice(0, 10).toLowerCase();
  if (selector === DEPOSIT.toLowerCase() || selector === EXECUTE.toLowerCase()) return;
  if ([...RELEASE].some(s => s.toLowerCase() === selector) || selector === '0x') throw new Error('The key cannot release funds. Only the creator can. Nothing was sent.');
  throw new Error('The key cannot call that. Nothing was sent.');
}
