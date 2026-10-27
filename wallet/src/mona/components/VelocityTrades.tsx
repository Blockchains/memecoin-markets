import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type Address, type Hex, type PublicClient, type WalletClient } from 'viem';
import { Btn } from './ui';
import { LiveMon, formatLive } from './LiveMon';
import { useVelocityBook } from './VelocityBook';
import { USDC_MON_EST } from '@/mona/lib/velocityFocus';
import { sendFault, type Net } from '@/mona/lib/vault';
import { assetBy, WMON } from '@/mona/lib/momentumCore';
import { tokenBalance } from '@/mona/lib/momentumData';
import { lockedSell, lockedUnwrap, releaseVaultWmon } from '@/mona/lib/deskVault';
import { sendDesk } from '@/mona/lib/deskSession';
import {
  directSpotReader, formatPay, listFillHolders, markFills, minOutOf, monWeiAtSpot, payLabel, readAllHeld, readFills, claimClose, releaseClose, sellFill, spotNow, subscribeBooks, tradeQty, writeFills, type Pay, type WalletFill,
} from '@/mona/lib/walletTrade';

const NO_HELD: { holder: string; fill: WalletFill }[] = [];
type HeldFill = WalletFill & { holder: Address };

type Receipt = { transactionHash: Hex };
type StakeRow = { id: string; title: string; sub: string; wei: bigint; perSec: bigint };
type Props = {
  net: Net;
  pub: PublicClient;
  account: Address;
  wallet: WalletClient | null;
  need: () => Promise<boolean>;
  send: (w: WalletClient, req: { to?: Address; data?: Hex; value?: bigint; gas?: bigint; quick?: boolean; broadcast?: boolean }) => Promise<Receipt>;
  toast: (t: string, k?: 'ok' | 'bad' | 'info') => void;
  /** Other positions on this page. Listed with the trades, largest value first. */
  staking?: StakeRow[];
  /** USDC per 1 MON, in USDC units. Used only to put a USDC-paid trade into the MON total. */
  usdcPerMon?: bigint | null;
  /** Live MON value of the open trades, so the page total can include them. */
  bookRef?: { current: { wei: bigint; per: bigint; at: number; sig: string } };
};

function legPx(tape: { legs?: Record<string, { px: number | null }> } | null, symbol: string): number | null {
  const key = symbol === 'WETH' ? 'ETH' : symbol === 'SOL' ? 'SOL' : 'BTC';
  const px = tape?.legs?.[key]?.px;
  return px != null && px > 0 ? px : null;
}

/** Wei per second implied by the shortest live tape print, so the counter keeps moving between pool quotes. */
function tapePerSec(back: bigint, symbol: string, tape: { legs?: Record<string, { s15?: number | null; m1?: number | null; m5?: number | null }> } | null): bigint {
  const key = symbol === 'WETH' ? 'ETH' : symbol === 'SOL' ? 'SOL' : 'BTC';
  const leg = tape?.legs?.[key];
  const pick = leg?.s15 != null ? { pct: leg.s15, win: 15n } : leg?.m1 != null ? { pct: leg.m1, win: 60n } : leg?.m5 != null ? { pct: leg.m5, win: 300n } : null;
  if (!pick || !Number.isFinite(pick.pct) || pick.pct === 0) return 0n;
  const bps = BigInt(Math.round(pick.pct * 100));
  if (bps === 0n) return 0n;
  return (back * bps) / (10_000n * pick.win);
}

/** A mark more than half away from the stake is a doubled or short coin count, not a price. */
function stakeBack(back: bigint, spent: bigint): bigint {
  if (spent <= 0n || back <= 0n) return back;
  if (back > spent + spent / 2n || back * 2n < spent) return spent;
  return back;
}

/** A rate that would reprice the whole stake in half a minute is a bad tick, not a speed. */
function limitPer(per: bigint, back: bigint): bigint {
  const limit = back > 30n ? back / 30n : 0n;
  if (per > limit || -per > limit) return 0n;
  return per;
}
/** What was put in, in MON wei. The 10 MON fold uses this, not a live sell quote. */
function entryWei(f: WalletFill): bigint {
  const v = BigInt(f.spent);
  if (f.pay === 'USDC') return v * BigInt(USDC_MON_EST) * 10n ** 12n;
  return v;
}

function paint(wei: bigint, spent: bigint, pay: Pay, per: bigint): { main: string; micro: string; pct: string; up: boolean; perUp: boolean | null } {
  const [main, micro] = formatLive(wei).split('|');
  const up = wei >= 0n;
  let pct = '–';
  const scale = pay === 'USDC' ? 10n ** 12n : 1n;
  const spentWei = spent * scale;
  if (spentWei > 0n) {
    const neg = wei < 0n;
    const bps = ((neg ? -wei : wei) * 10000n) / spentWei;
    pct = `${neg ? '−' : '+'}${bps / 100n}.${(bps % 100n).toString().padStart(2, '0')}%`;
  }
  return { main: main ?? '', micro: micro ?? '', pct, up, perUp: per > 0n ? true : per < 0n ? false : null };
}

/**
 * Profit since the fill. The tail keeps moving at the change between the last two quotes,
 * then snaps when the next quote lands. Same clock idea as the staking counter.
 */
function LivePnl({ pnl, perSec, spent, pay, testid }: { pnl: bigint; perSec: bigint; spent: bigint; pay: Pay; testid?: string }) {
  const scale = pay === 'USDC' ? 10n ** 12n : 1n;
  const per = limitPer(perSec, spent > 0n ? spent : 0n);
  const anchor = useRef({ v: 0n, t: 0, per: 0n, spent: 0n });
  const [view, setView] = useState(() => paint(pnl * scale, spent, pay, per * scale));
  useEffect(() => {
    anchor.current = { v: pnl * scale, t: performance.now(), per: per * scale, spent };
    setView(paint(pnl * scale, spent, pay, per * scale));
  }, [pnl, per, spent, pay]);
  useEffect(() => {
    let raf = 0;
    let last = '';
    const frame = (now: number) => {
      const a = anchor.current;
      const dt = BigInt(Math.max(0, Math.floor(now - a.t)));
      let extra = a.per === 0n || dt === 0n ? 0n : (a.per * dt) / 1000n;
      // A bad rate must not walk the number off the last real quote. A quarter of a percent is the whole tail.
      const cap = a.spent > 0n ? a.spent / 400n : 0n;
      if (cap > 0n) {
        if (extra > cap) extra = cap;
        if (extra < -cap) extra = -cap;
      }
      const next = paint(a.v + extra, a.spent, pay, a.per);
      const sig = `${next.main}|${next.micro}|${next.pct}|${next.perUp}`;
      if (sig !== last) { last = sig; setView(next); }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [pay]);
  const tone = view.up ? 'text-emerald-300' : 'text-rose-300';
  const tail = view.perUp == null ? tone : view.perUp ? 'text-emerald-300/90' : 'text-rose-300/90';
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2" data-testid={testid} data-live="1">
      <span className={`font-mono text-3xl leading-tight tabular-nums ${tone}`}>
        {view.main}
        <span className={`ml-px align-baseline text-[0.62em] font-medium ${tail}`}>{view.micro}</span>
        <span className="ml-1 align-baseline font-sans text-[0.45em] font-normal text-zinc-500">{payLabel(pay)}</span>
      </span>
      <span className={`shrink-0 font-mono text-sm tabular-nums ${tone}`}>{view.pct}</span>
    </span>
  );
}

export function VelocityTrades(p: Props) {
  const held = useSyncExternalStore(subscribeBooks, readAllHeld, () => NO_HELD);
  const rows = useMemo<HeldFill[]>(() => held.map(x => ({ ...x.fill, holder: x.holder as Address })), [held]);
  const [quotes, setQuotes] = useState<Record<string, { back: bigint; sqrt: bigint; mon: boolean; px: number | null }>>({});
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const { tape } = useVelocityBook();
  const tapeRef = useRef(tape);
  tapeRef.current = tape;
  const gen = useRef(0);
  const pace = useRef(new Map<string, { back: bigint; gen: number; at: number; per: bigint }>());

  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') setNow(Date.now()); }, 1_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (p.net.id !== 143 || !rows.length) { setQuotes({}); return; }
    let on = true;
    const books = () => listFillHolders().map(holder => ({ holder: holder as Address, fills: readFills(holder) }));
    const tickQuotes = async () => {
      const open = books();
      const reader = directSpotReader(p.net.id, p.net.rpc);
      const fills = open.flatMap(b => b.fills);
      const q = await markFills(reader, p.account, fills).catch(() => ({} as Record<string, bigint>));
      if (!on) return;
      gen.current += 1;
      setQuotes(prev => {
        const next = { ...prev };
        for (const f of fills) {
          const back = q[f.id];
          if (back == null || back <= 0n) continue;
          next[f.id] = { back, sqrt: 0n, mon: false, px: legPx(tapeRef.current, f.symbol) };
        }
        return next;
      });
    };
    void tickQuotes();
    const quotesT = setInterval(() => { if (document.visibilityState === 'visible') void tickQuotes(); }, 1_000);
    return () => { on = false; clearInterval(quotesT); };
  }, [p.account, p.net.id, p.pub, rows]);

  const shownBack = (f: WalletFill): bigint | undefined => quotes[f.id]?.back;

  const rateOf = (id: string, back: bigint) => {
    const g = gen.current;
    const nowMs = performance.now();
    const prev = pace.current.get(id);
    if (!prev) { pace.current.set(id, { back, gen: g, at: nowMs, per: 0n }); return 0n; }
    if (prev.gen === g) return limitPer(prev.per, back);
    if (prev.back === back) {
      const per = limitPer(prev.per, back);
      pace.current.set(id, { ...prev, gen: g, per });
      return per;
    }
    const dt = BigInt(Math.max(1, Math.floor(nowMs - prev.at)));
    const jump = back > prev.back ? back - prev.back : prev.back - back;
    // A one-tick jump of more than 1% is a corrected coin count, not a speed. Do not integrate it.
    if (prev.back > 0n && jump * 100n > prev.back) {
      pace.current.set(id, { back, gen: g, at: nowMs, per: 0n });
      return 0n;
    }
    const per = limitPer(((back - prev.back) * 1000n) / dt, back);
    pace.current.set(id, { back, gen: g, at: nowMs, per });
    return per;
  };

  const toMon = (pay: Pay, amount: bigint) => {
    if (pay !== 'USDC') return amount;
    const px = p.usdcPerMon;
    if (px && px > 0n) return (amount * 10n ** 18n) / px;
    return amount * BigInt(USDC_MON_EST) * 10n ** 12n;
  };

  const close = async (f: HeldFill, take: 'MON' | 'USDC' = 'MON') => {
    if (busy) return;
    setBusy(f.id);
    setNote('');
    const fast = directSpotReader(p.net.id, p.net.rpc);
    const within = <T,>(work: Promise<T>, ms: number, fallback: T) => Promise.race([
      work.catch(() => fallback),
      new Promise<T>(resolve => { setTimeout(() => resolve(fallback), ms); }),
    ]);
    try {
      if (f.holder.toLowerCase() !== p.account.toLowerCase()) {
        const lane = `${f.holder.toLowerCase()}:${f.symbol}`;
        if (!claimClose(lane)) { setNote('Close already sending.'); return; }
        try {
          const a = assetBy(f.symbol);
          const vault = f.holder;
          if (!a) return;
          const known = quotes[f.id]?.back;
          const spot = spotNow(f.symbol);
          const qty = spot ? tradeQty(BigInt(f.qty), BigInt(f.spent), spot.sqrt, spot.mon) : BigInt(f.qty);
          const worth = known && known > 0n ? known : spot ? monWeiAtSpot(spot.sqrt, spot.mon, qty) : 0n;
          if (qty <= 0n || worth <= 0n) { setNote('No pool price. Nothing was sent.'); return; }
          const minOut = (worth * 5000n) / 10_000n;
          if (minOut <= 0n) { setNote('The swap has no minimum. Nothing was sent.'); return; }
          await sendDesk(p.net, fast, { ...lockedSell(a, vault, qty, minOut), gas: 550_000n }, { receiptMs: 0, gasMs: 200 });
          writeFills(vault, readFills(vault).filter(x => x.id !== f.id));
          p.toast(`Closed ${f.symbol}.`, 'ok');
          setBusy(null);
          void releaseVaultWmon(fast, vault, amount => sendDesk(p.net, fast, { ...lockedUnwrap(vault, amount), gas: 160_000n }, { receiptMs: 0, gasMs: 200 })).catch(() => undefined);
        } finally { releaseClose(lane); }
        return;
      }
      if (!p.wallet) return;
      const known = quotes[f.id]?.back ?? null;
      const r = await sellFill(fast, p.account, f, req => p.send(p.wallet!, req), p.need, known, take);
      if (r.gone) writeFills(p.account, readFills(p.account).filter(x => x.id !== f.id));
      setNote(r.text);
      if (r.ok) p.toast(`Closed ${f.symbol}.`, 'ok');
    } catch (e) {
      const fault = sendFault(e);
      const sent = fault.pending || /timed out while waiting for transaction|still landing|was submitted/i.test(fault.text);
      const failed = /transaction failed|rejected|reverted/i.test(fault.text);
      if (sent && !failed) {
        writeFills(f.holder, readFills(f.holder).filter(x => x.id !== f.id));
        p.toast(`Closed ${f.symbol}.`, 'ok');
        return;
      }
      const hidden = /desk will not send|not in this browser|not in the vault|no vault is bound|network is busy|already open|couldn.t finish reading/i.test(fault.text);
      setNote(hidden ? 'The close did not send.' : fault.text);
    } finally {
      setBusy(null);
    }
  };

  const staking = p.staking ?? [];
  const live = new Map<string, { back: bigint; per: bigint }>();
  let bookWei = 0n;
  let bookPer = 0n;
  for (const f of rows) {
    const raw = shownBack(f);
    if (raw == null) continue;
    const back = stakeBack(raw, BigInt(f.spent));
    const per = (() => { const measured = rateOf(f.id, back); return measured !== 0n ? measured : tapePerSec(back, f.symbol, tape); })();
    live.set(f.id, { back, per });
    bookWei += toMon(f.pay, back);
    bookPer += toMon(f.pay, per);
  }
  if (p.bookRef) {
    const sig = `${bookWei}|${bookPer}`;
    if (p.bookRef.current.sig !== sig) p.bookRef.current = { wei: bookWei, per: bookPer, at: performance.now(), sig };
  }
  type Item = { wei: bigint; id: string; stake?: StakeRow; fill?: HeldFill };
  const byWei = (a: Item, b: Item) => (a.wei > b.wei ? -1 : a.wei < b.wei ? 1 : a.id < b.id ? -1 : 1);
  const stakes: Item[] = staking.map(r => ({ wei: r.wei, id: r.id, stake: r }));
  const fills: Item[] = rows.map(f => {
    const back = live.get(f.id)?.back;
    return { wei: back != null && back > 0n ? toMon(f.pay, back) : entryWei(f), id: f.id, fill: f };
  });
  const items = [...stakes, ...fills].sort(byWei);
  const mixed = p.staking != null;

  const card = (item: Item) => {
    if (item.stake) {
      const r = item.stake;
      return (
        <div key={r.id} className="grid gap-0.5 rounded-2xl border border-white/10 bg-black/20 px-3 py-2.5" data-testid={`money-large-${r.id}`} data-size={r.wei.toString()}>
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="text-sm font-semibold text-white">{r.title}</span>
            <span className="min-w-0 flex-1 truncate text-xs text-zinc-500">{r.sub}</span>
          </div>
          <div className="font-mono text-3xl leading-tight text-white">
            <LiveMon wei={r.wei} perSec={r.perSec} testid={`money-large-val-${r.id}`} className="text-3xl" />
          </div>
        </div>
      );
    }
    const f = item.fill!;
    const spent = BigInt(f.spent);
    const held = Math.max(0, (now / 1000 - f.openedAt) / 3600);
    const row = live.get(f.id);
    return (
      <div key={f.id} className="grid gap-2 rounded-2xl border border-white/10 bg-black/20 p-3" data-testid={`money-velocity-${f.symbol}`} data-size={item.wei.toString()}>
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="text-sm font-semibold text-white">{f.symbol}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-zinc-400">{f.name}</span>
          <span className="shrink-0 text-[11px] text-zinc-500">Velocity</span>
        </div>
        {row == null
          ? <span className="font-mono text-xs text-zinc-400" data-testid={`money-velocity-pnl-${f.symbol}`}>quoting</span>
          : <LivePnl pnl={row.back - spent} perSec={row.per} spent={spent} pay={f.pay} testid={`money-velocity-pnl-${f.symbol}`} />}
        <p className="font-mono text-[11px] text-zinc-300">
          In {formatPay(f.pay, spent)} {payLabel(f.pay)}
          {row != null ? ` · back ${formatPay(f.pay, row.back)} ${payLabel(f.pay)}` : ''}
          {` · ${held.toFixed(2)} / ${f.holdH}h`}
        </p>
        <div className="grid grid-cols-2 gap-1">
          <Btn kind="danger" className="relative min-h-11 overflow-hidden" disabled={!!busy || (f.holder.toLowerCase() === p.account.toLowerCase() && !p.wallet)} onClick={() => void close(f)} data-testid={`money-velocity-close-${f.symbol}`}>
            {busy === f.id && <span className="pointer-events-none absolute inset-y-0 left-0 w-2/5 animate-[opp-sweep_0.7s_linear_infinite] bg-gradient-to-r from-transparent via-white/40 to-transparent" aria-hidden />}
            <span className="relative">{busy === f.id ? 'Closing…' : 'Close'}</span>
          </Btn>
          <Btn kind="ghost" className="min-h-11" disabled={!!busy || f.symbol === 'USDCm' || f.holder.toLowerCase() !== p.account.toLowerCase() || !p.wallet} onClick={() => void close(f, 'USDC')} data-testid={`money-velocity-usdc-${f.symbol}`}>
            USDC
          </Btn>
        </div>
      </div>
    );
  };

  return (
    <div className="mt-3 grid gap-2" data-testid="money-velocity">
      <div className="flex min-w-0 items-center gap-2" data-testid="money-large">
        <h2 className="min-w-0 flex-1 text-sm font-semibold text-zinc-100">{mixed ? 'Positions' : 'Velocity trades'}</h2>
        <span className="font-mono text-[11px] text-zinc-500">{mixed ? `${items.length} · largest first` : rows.length > 0 ? `${rows.length} open` : ''}</span>
      </div>
      {!rows.length && !staking.length && <p className="text-xs text-zinc-500">No open trade. An Enter on Velocity shows here and updates live.</p>}
      {items.map(card)}
      {note && <p className="text-xs text-zinc-300" data-testid="money-velocity-note">{note}</p>}
    </div>
  );
}

/** Sell every open velocity fill. Stops on the first wallet rejection or a quote of zero. */
export async function closeAllVelocity(
  p: Pick<Props, 'pub' | 'account' | 'wallet' | 'need' | 'send'>,
): Promise<string | null> {
  if (!p.wallet) return 'Connect a wallet first.';
  for (const f of readFills(p.account)) {
    try {
      const r = await sellFill(p.pub, p.account, f, req => p.send(p.wallet!, req), p.need);
      if (r.gone) writeFills(p.account, readFills(p.account).filter(x => x.id !== f.id));
      if (!r.ok && !r.gone) return r.text;
    } catch (e) {
      return sendFault(e).text;
    }
  }
  return null;
}
