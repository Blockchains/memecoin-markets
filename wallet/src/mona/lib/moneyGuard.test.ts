import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Address, PublicClient } from 'viem';
import { boundDesk, clearDeskVault } from './deskBind.ts';
import { confirmDeskTarget } from './deskVault.ts';
import { ADDR, applyStakeReads, largePositions, stakeFromRead, valueToken, watchList, ZERO_SLOPE, type Discovered, type Rates, type TokenPos } from './positionsCore.ts';

const vault = '0x1111111111111111111111111111111111111111' as Address;
const exec = '0x2222222222222222222222222222222222222222' as Address;
const owner = '0x3333333333333333333333333333333333333333' as Address;
const other = '0x4444444444444444444444444444444444444444' as Address;

function chain(ex: Address | null, ow: Address | null, reads: { n: number }) {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      reads.n += 1;
      if (functionName === 'executor') { if (!ex) throw new Error('down'); return ex; }
      if (functionName === 'owner') { if (!ow) throw new Error('down'); return ow; }
      throw new Error(functionName);
    },
  } as unknown as PublicClient;
}

const rates: Rates = { aprMON: null, gMON: null, sMON: 1121268714727042121n, usdcPerMon: null, venue: null };
const smon = { sym: 'sMON', address: ADDR.sMON, decimals: 18, kind: 'lst' as const };

describe('desk target', () => {
  it('binds after a refresh when this key still executes the vault', async () => {
    clearDeskVault();
    const reads = { n: 0 };
    assert.equal(await confirmDeskTarget(chain(exec, owner, reads), vault, exec, owner), true);
    assert.equal(boundDesk()?.vault, vault.toLowerCase());
    assert.equal(boundDesk()?.executor, exec.toLowerCase());
    assert.ok(reads.n >= 2);
  });

  it('does not bind a vault this key does not execute', async () => {
    clearDeskVault();
    assert.equal(await confirmDeskTarget(chain(other, owner, { n: 0 }), vault, exec, owner), false);
    assert.equal(boundDesk(), null);
  });

  it('still binds when the owner read fails and the executor matches', async () => {
    clearDeskVault();
    assert.equal(await confirmDeskTarget(chain(exec, null, { n: 0 }), vault, exec, owner), true);
    assert.equal(boundDesk()?.executor, exec.toLowerCase());
  });

  it('refuses a different owner when that read succeeds', async () => {
    clearDeskVault();
    assert.equal(await confirmDeskTarget(chain(exec, other, { n: 0 }), vault, exec, owner), false);
    assert.equal(boundDesk(), null);
  });

  it('uses the cache and does not read the chain again', async () => {
    clearDeskVault();
    const reads = { n: 0 };
    await confirmDeskTarget(chain(exec, owner, reads), vault, exec, null);
    const n = reads.n;
    assert.equal(await confirmDeskTarget(chain(null, null, reads), vault, exec, owner), true);
    assert.equal(reads.n, n);
  });
});

describe('staked receipts', () => {
  const qty = 795n * 10n ** 18n;

  it('keeps the last balance when the read fails, and drops it only on a real zero', () => {
    const first = stakeFromRead({ ok: true, amount: qty }, smon, rates, undefined);
    assert.ok(first);
    assert.equal(stakeFromRead({ ok: false, amount: 0n }, smon, rates, first)?.amount, qty);
    assert.equal(stakeFromRead({ ok: true, amount: 0n }, smon, rates, first), null);
    assert.equal(stakeFromRead({ ok: false, amount: 0n }, smon, rates, undefined), null);
  });

  it('puts a missing sMON and gMON on the board, and a failed tick cannot remove them', () => {
    const added = applyStakeReads([], [
      { address: ADDR.sMON, status: 'success', amount: qty },
      { address: ADDR.gMON, status: 'success', amount: 580n * 10n ** 18n },
    ], rates);
    assert.deepEqual(added.map(t => t.sym).sort(), ['gMON', 'sMON']);
    const held = applyStakeReads(added, [
      { address: ADDR.sMON, status: 'failure', amount: 0n },
      { address: ADDR.gMON, status: 'failure', amount: 0n },
    ], rates);
    assert.equal(held.length, 2);
    const d: Discovered = {
      vaults: [],
      wallet: { account: owner, aprMon: 0n, aprMonValue: null, aprRequests: [], pools: [], errors: [], tokens: held },
      poolsOk: true,
      walletMon: 0n,
    };
    const rows = largePositions(d, owner, ZERO_SLOPE);
    assert.ok(rows.some(r => r.id === 'lst-sMON' && r.wei > qty));
    assert.ok(rows.some(r => r.id === 'lst-gMON' && r.wei === 580n * 10n ** 18n));
  });

  it('does not add a lookalike receipt to the real staking balance', () => {
    const fresh = '0x5555555555555555555555555555555555555555' as Address;
    const list = watchList([{ address: fresh, sym: 'sMON', decimals: 18 }], []);
    assert.ok(list.some(t => t.address === fresh));
    assert.equal(valueToken({ sym: 'sMON', address: fresh, decimals: 18, amount: 50n * 10n ** 18n, kind: 'lst', source: 'transfer-logs' }, rates).monValue, null);
    const real = valueToken({ sym: 'sMON', address: ADDR.sMON, decimals: 18, amount: qty, kind: 'lst', source: 'known' }, rates);
    const fake: TokenPos = { sym: 'sMON', address: fresh, decimals: 18, amount: 50n * 10n ** 18n, kind: 'lst', monValue: 50n * 10n ** 18n, priced: 'live', note: '', source: 'transfer-logs' };
    const d: Discovered = {
      vaults: [],
      wallet: { account: owner, aprMon: 0n, aprMonValue: null, aprRequests: [], pools: [], errors: [], tokens: [real, fake] },
      poolsOk: true,
      walletMon: 0n,
    };
    const row = largePositions(d, owner, ZERO_SLOPE).find(r => r.id === 'lst-sMON');
    assert.equal(row?.wei, real.monValue);
  });
});
