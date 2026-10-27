import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimClose, minOutOf, monWeiAtSpot, qtyAtSpot, recordedQty, releaseClose, tradeQty } from './walletTrade.ts';

const Q96 = 2n ** 96n;

describe('spot price', () => {
  it('sells a buy back to the same MON', () => {
    const sqrt = Q96 * 2n;
    const spent = 50n * 10n ** 18n;
    const qty = qtyAtSpot(spent, sqrt, false);
    const back = monWeiAtSpot(sqrt, false, qty);
    assert.ok(back > 0n && back <= spent && spent - back < 1_000n);
  });

  it('prices one lot, not a doubled balance', () => {
    const sqrt = Q96;
    const spent = 50n * 10n ** 18n;
    const fair = qtyAtSpot(spent, sqrt, true);
    assert.equal(tradeQty(fair * 2n, spent, sqrt, true), fair);
    assert.equal(tradeQty(fair, spent, sqrt, true), fair);
  });

  it('keeps a real fill and replaces one that swallowed another lot', () => {
    const quoted = 1_000n;
    assert.equal(recordedQty(quoted, quoted), quoted);
    assert.equal(recordedQty(quoted + quoted / 20n, quoted), quoted + quoted / 20n);
    assert.equal(recordedQty(quoted * 3n, quoted), quoted);
    assert.equal(recordedQty(0n, quoted), quoted);
  });

  it('keeps a one percent floor under the pool', () => {
    assert.equal(minOutOf(10_000n), 9_900n);
    assert.equal(minOutOf(0n), 0n);
  });

  it('lets only one close of a coin sign', () => {
    assert.equal(claimClose('lane'), true);
    assert.equal(claimClose('lane'), false);
    releaseClose('lane');
    assert.equal(claimClose('lane'), true);
    releaseClose('lane');
  });
});
