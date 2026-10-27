import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData, parseAbi } from 'viem';
import { ASSETS, PCS, WMON, decodeRid } from './momentumCore.ts';
import { freshRid, lockedCreate, lockedEntry, lockedSell, ownerReturnCalls } from './deskVault.ts';

const weth = ASSETS[0];

describe('owner return', () => {
  const vault = '0x1111111111111111111111111111111111111111';
  const owner = '0x2222222222222222222222222222222222222222';
  const token = '0x3333333333333333333333333333333333333333';

  it('sends tokens to the owner, then the MON, and never to the executor', () => {
    const calls = ownerReturnCalls(vault, owner, [{ address: token, amount: 5n, symbol: 'WETH' }, { address: token, amount: 0n, symbol: 'WBTC' }]);
    assert.equal(calls.length, 2);
    const abi = parseAbi(['function withdrawToken(address token,address to,uint256 amount)', 'function emergencyWithdrawAll()']);
    const tok = decodeFunctionData({ abi, data: calls[0].data });
    assert.equal((tok.args as readonly unknown[])[1], owner);
    const mon = decodeFunctionData({ abi, data: calls[1].data });
    assert.equal(mon.functionName, 'emergencyWithdrawAll');
  });
});

describe('locked vault', () => {
  it('creates with no payees and only the swap and the unwrap', () => {
    const cap = 1000n * 10n ** 18n;
    const built = lockedCreate('0x2222222222222222222222222222222222222222', cap);
    const abi = parseAbi(['function createVault(address executor,uint256 perPaymentCap,uint256 budget,address[] recipients,(address target,bytes4 selector,uint8 recipientWord)[] rules,(address token,uint256 cap)[] caps) payable returns (address)']);
    const d = decodeFunctionData({ abi, data: built.data });
    const args = d.args as readonly any[];
    assert.equal(args[1], cap);
    assert.equal(args[2], cap);
    assert.equal(args[3].length, 0);
    assert.equal(args[4].length, 2);
    assert.equal(args[4][0].target.toLowerCase(), PCS.router.toLowerCase());
    assert.equal(args[4][0].selector, '0x04e45aaf');
    assert.equal(args[4][1].target.toLowerCase(), WMON.toLowerCase());
    assert.equal(args[4][1].selector, '0x2e1a7d4d');
  });

  it('pays the buy and the sell to the vault, and does not use multicall', () => {
    const vault = '0x1111111111111111111111111111111111111111';
    const buy = lockedEntry(weth, vault, 10n ** 18n, 1n);
    const sell = lockedSell(weth, vault, 5n, 1n);
    const vaultWord = vault.slice(2).toLowerCase();
    assert.equal(buy.data.toLowerCase().includes(vaultWord), true);
    assert.equal(sell.data.toLowerCase().includes(vaultWord), true);
    assert.equal(sell.data.toLowerCase().includes('5ae401dc'), false);
    assert.equal(buy.data.toLowerCase().includes('04e45aaf'), true);
  });

  it('gives every attempt its own id and keeps the amount', () => {
    const a = freshRid(1, weth.idx, 123n);
    const b = freshRid(1, weth.idx, 123n);
    assert.notEqual(a, b);
    const d = decodeRid(a);
    assert.equal(d?.action, 1);
    assert.equal(d?.amount, 123n);
  });
});
