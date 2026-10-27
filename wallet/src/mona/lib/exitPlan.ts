export type ExitWhy = 'stop' | 'target' | 'hold';
export type ExitFill = { id: string; spent: string; lossPct: number; targetPct: number; holdH: number; openedAt: number };
export type CloseResult = { ok: boolean; gone: boolean; text: string };

/** Which preset closes this fill, if any. Stop, then target, then the hold. A quote of zero is not an exit. */
export function exitWhy(fill: Pick<ExitFill, 'spent' | 'lossPct' | 'targetPct' | 'holdH' | 'openedAt'>, back: bigint, nowSec: number): ExitWhy | null {
  const spent = BigInt(fill.spent);
  if (spent <= 0n || back <= 0n) return null;
  const bps = ((back - spent) * 10_000n) / spent;
  const loss = BigInt(Math.round(fill.lossPct * 100));
  const target = BigInt(Math.round(fill.targetPct * 100));
  if (bps <= -loss) return 'stop';
  if (bps >= target) return 'target';
  if ((nowSec - fill.openedAt) / 3600 >= fill.holdH) return 'hold';
  return null;
}

export type ExitAction =
  | { kind: 'drop'; id: string }
  | { kind: 'close'; id: string; why: ExitWhy; result: CloseResult };

/**
 * One pass over open fills. The first that is empty, or through its stop, target, or hold, is the one that acts.
 * A missing quote is skipped. The rest wait for the next pass.
 */
export async function runExitTick<T extends ExitFill>(
  rows: T[],
  mark: (f: T) => Promise<bigint | null>,
  sell: (f: T) => Promise<CloseResult>,
  nowSec: number,
): Promise<{ rows: T[]; action: ExitAction | null }> {
  for (const f of rows) {
    let back: bigint | null;
    try { back = await mark(f); } catch { continue; }
    if (back == null) continue;
    if (back === 0n) return { rows: rows.filter(x => x.id !== f.id), action: { kind: 'drop', id: f.id } };
    const why = exitWhy(f, back, nowSec);
    if (!why) continue;
    const result = await sell(f);
    const next = result.gone ? rows.filter(x => x.id !== f.id) : rows;
    return { rows: next, action: { kind: 'close', id: f.id, why, result } };
  }
  return { rows, action: null };
}
