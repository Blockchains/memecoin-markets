import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exitWhy, runExitTick, type ExitFill } from './exitPlan.ts';

const spent = 10_000n * 10n ** 18n;
const at = (bps: bigint) => spent + (spent * bps) / 10_000n;

function fill(over: Partial<ExitFill> = {}): ExitFill {
  return {
    id: 'a', spent: spent.toString(),
    holdH: 0.25, lossPct: 1.1, targetPct: 1.6, openedAt: 1_000_000,
    ...over,
  };
}

describe('exit presets', () => {
  const open = 1_000_000;
  const holdAt = open + 0.25 * 3600;

  it('does nothing inside the band and before the hold', () => {
    assert.equal(exitWhy(fill(), at(0n), open + 60), null);
    assert.equal(exitWhy(fill(), at(-109n), open + 60), null);
    assert.equal(exitWhy(fill(), at(159n), open + 60), null);
    assert.equal(exitWhy(fill(), at(0n), holdAt - 1), null);
  });

  it('stops at the preset and not one basis point inside it', () => {
    for (const stop of [0.8, 1.1, 1.5, 2.5]) {
      const bps = BigInt(Math.round(stop * 100));
      assert.equal(exitWhy(fill({ lossPct: stop }), at(-bps), open + 10), 'stop');
      assert.equal(exitWhy(fill({ lossPct: stop }), at(-(bps - 1n)), open + 10), null);
    }
  });

  it('takes profit at the preset and not one basis point inside it', () => {
    for (const target of [1.6, 2.4, 3.5]) {
      const bps = BigInt(Math.round(target * 100));
      assert.equal(exitWhy(fill({ targetPct: target }), at(bps), open + 10), 'target');
      assert.equal(exitWhy(fill({ targetPct: target }), at(bps - 1n), open + 10), null);
    }
  });

  it('exits when the hold is reached, for each preset', () => {
    for (const hold of [0.25, 0.5, 1]) {
      const due = open + hold * 3600;
      assert.equal(exitWhy(fill({ holdH: hold }), at(0n), due), 'hold');
      assert.equal(exitWhy(fill({ holdH: hold }), at(0n), due - 1), null);
    }
  });

  it('lets a stop or a target beat the hold when both are true', () => {
    assert.equal(exitWhy(fill(), at(-110n), holdAt), 'stop');
    assert.equal(exitWhy(fill(), at(160n), holdAt), 'target');
  });
});

describe('exit pass', () => {
  const open = 1_000_000;

  it('sells the stopped fill and removes it only when the close lands', async () => {
    const sold: string[] = [];
    const row = fill();
    const done = await runExitTick([row], async () => at(-110n), async f => { sold.push(f.id); return { ok: true, gone: true, text: 'Closed back to MON.' }; }, open + 10);
    assert.deepEqual(sold, ['a']);
    assert.equal(done.action?.kind, 'close');
    if (done.action?.kind === 'close') assert.equal(done.action.why, 'stop');
    assert.equal(done.rows.length, 0);
  });

  it('sells on the target', async () => {
    const done = await runExitTick([fill()], async () => at(160n), async () => ({ ok: true, gone: true, text: 'Closed back to MON.' }), open + 10);
    assert.equal(done.action?.kind, 'close');
    if (done.action?.kind === 'close') assert.equal(done.action.why, 'target');
    assert.equal(done.rows.length, 0);
  });

  it('sells when the hold is up and the price has not hit either side', async () => {
    const done = await runExitTick([fill()], async () => at(0n), async () => ({ ok: true, gone: true, text: 'Closed back to MON.' }), open + 900);
    assert.equal(done.action?.kind, 'close');
    if (done.action?.kind === 'close') assert.equal(done.action.why, 'hold');
  });

  it('does not sell inside the band, and does not drop a missing quote', async () => {
    let sells = 0;
    const rows = [fill()];
    const held = await runExitTick(rows, async () => at(-50n), async () => { sells++; return { ok: true, gone: true, text: '' }; }, open + 10);
    const quiet = await runExitTick(rows, async () => null, async () => { sells++; return { ok: true, gone: true, text: '' }; }, open + 10);
    assert.equal(sells, 0);
    assert.equal(held.action, null);
    assert.equal(quiet.action, null);
    assert.equal(quiet.rows.length, 1);
  });

  it('drops an empty wallet without sending a swap', async () => {
    let sells = 0;
    const done = await runExitTick([fill()], async () => 0n, async () => { sells++; return { ok: true, gone: true, text: '' }; }, open + 10);
    assert.equal(sells, 0);
    assert.equal(done.action?.kind, 'drop');
    assert.equal(done.rows.length, 0);
  });

  it('skips a fill whose quote failed and closes the next one that is through its stop', async () => {
    const sold: string[] = [];
    const done = await runExitTick(
      [fill({ id: 'first' }), fill({ id: 'second' })],
      async f => (f.id === 'first' ? null : at(-110n)),
      async f => { sold.push(f.id); return { ok: true, gone: true, text: 'Closed back to MON.' }; },
      open + 10,
    );
    assert.deepEqual(sold, ['second']);
    assert.equal(done.rows.map(r => r.id).join(), 'first');
  });

  it('closes only one fill per pass', async () => {
    const sold: string[] = [];
    const done = await runExitTick(
      [fill({ id: 'first' }), fill({ id: 'second' })],
      async () => at(160n),
      async f => { sold.push(f.id); return { ok: true, gone: true, text: 'Closed back to MON.' }; },
      open + 10,
    );
    assert.deepEqual(sold, ['first']);
    assert.equal(done.rows.map(r => r.id).join(), 'second');
  });

  it('keeps the fill when the wallet does not confirm', async () => {
    const done = await runExitTick([fill()], async () => at(-200n), async () => ({ ok: false, gone: false, text: 'Wallet did not confirm. Nothing was sent.' }), open + 10);
    assert.equal(done.rows.length, 1);
    if (done.action?.kind === 'close') assert.equal(done.action.result.gone, false);
  });
});
