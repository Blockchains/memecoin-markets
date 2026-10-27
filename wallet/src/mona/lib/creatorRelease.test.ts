import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { ASSETS } from './momentumCore.ts';
import { assertDeskPayload, assertKeyMaySend, profitRecipient, releaseToCreator } from './creatorRelease.ts';
import { lockedEntry, lockedSell, lockedUnwrap } from './deskVault.ts';

const abi = parseAbi([
  'function withdrawToken(address token,address to,uint256 amount)',
  'function emergencyWithdrawAll()',
  'function withdraw(address to,uint256 amount)',
  'function transfer(address to,uint256 amount)',
  'function deposit() payable',
]);
const vault = '0x1111111111111111111111111111111111111111';
const creator = '0x2222222222222222222222222222222222222222';
const stranger = '0x3333333333333333333333333333333333333333';

describe('creator release', () => {
  it('pays tokens only to the creator and sends MON with no address', () => {
    const calls = releaseToCreator(vault, creator, [{ address: ASSETS[0].address, amount: 5n, symbol: 'WETH' }]);
    const tok = decodeFunctionData({ abi, data: calls[0].data });
    assert.equal((tok.args as readonly unknown[])[1], creator);
    const mon = decodeFunctionData({ abi, data: calls[1].data });
    assert.equal(mon.functionName, 'emergencyWithdrawAll');
    assert.equal(mon.args, undefined);
    assert.equal(calls[1].data.toLowerCase().includes(stranger.slice(2).toLowerCase()), false);
  });

  it('pays trading-key profit only to the vault owner', () => {
    assert.equal(profitRecipient(creator, creator), creator);
    assert.throws(() => profitRecipient(creator, stranger), /creator/);
    assert.throws(() => profitRecipient('0x0000000000000000000000000000000000000000', creator), /creator/);
  });

  it('rejects a zero creator', () => {
    assert.throws(() => releaseToCreator(vault, '0x0000000000000000000000000000000000000000', []), /No creator/);
  });

  it('lets the key trade and deposit, and blocks every release', () => {
    const weth = ASSETS[0];
    assert.doesNotThrow(() => assertKeyMaySend(lockedEntry(weth, vault, 10n ** 18n, 1n).data, 0n));
    assert.doesNotThrow(() => assertKeyMaySend(lockedSell(weth, vault, 5n, 1n).data, 0n));
    assert.doesNotThrow(() => assertKeyMaySend(lockedUnwrap(vault, 1n).data, 0n));
    assert.doesNotThrow(() => assertKeyMaySend(encodeFunctionData({ abi, functionName: 'deposit' }), 10n));
    for (const data of [
      encodeFunctionData({ abi, functionName: 'withdraw', args: [stranger, 1n] }),
      encodeFunctionData({ abi, functionName: 'withdrawToken', args: [ASSETS[0].address, stranger, 1n] }),
      encodeFunctionData({ abi, functionName: 'emergencyWithdrawAll' }),
      encodeFunctionData({ abi, functionName: 'transfer', args: [stranger, 1n] }),
    ]) assert.throws(() => assertKeyMaySend(data, 0n), /cannot/);
    assert.throws(() => assertKeyMaySend('0x', 1n), /cannot send MON/);
  });

  it('refuses a swap that pays anyone but the vault, or a zero minimum', () => {
    const weth = ASSETS[0];
    assert.doesNotThrow(() => assertDeskPayload(vault, lockedEntry(weth, vault, 10n ** 18n, 5n).data, 0n));
    assert.doesNotThrow(() => assertDeskPayload(vault, lockedSell(weth, vault, 5n, 1n).data, 0n));
    assert.doesNotThrow(() => assertDeskPayload(vault, lockedUnwrap(vault, 1n).data, 0n));
    assert.throws(() => assertDeskPayload(vault, lockedEntry(weth, stranger, 10n ** 18n, 5n).data, 0n), /pay the vault/);
    assert.throws(() => assertDeskPayload(vault, lockedEntry(weth, vault, 10n ** 18n, 0n).data, 0n), /minimum/);
  });
});
