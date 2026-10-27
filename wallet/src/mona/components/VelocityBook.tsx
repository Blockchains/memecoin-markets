// Velocity book: 100 offers, re-scored every few seconds from the Coinbase tape + Monad candles + X.
// Nothing here broadcasts. Sign still goes through the one-signature entry review.
import { useEffect, useMemo, useState } from 'react';
import { Loader2, Zap } from 'lucide-react';
import { Btn, Card, Pill } from './ui';
import { loadCandles, loadFreshSentiment } from '@/mona/lib/momentumData';
import { usableSentiment } from '@/mona/lib/sentiment';
import { readVelocityTape, type VelocityTape } from '@/mona/lib/velocityTape';
import { BOOK_SIZE, STRATEGIES, buildBook, VELOCITY_SYMBOLS, type BookTape, type HeatCell, type Offer, type TapeKey, type VSymbol } from '@/mona/lib/velocityBook';
import { tradable } from '@/mona/lib/velocityFocus';
import type { Candle } from '@/mona/lib/momentumCore';

const TAPE_MS = 400;
const SLOW_MS = 60_000;
type Family = 'all' | 'live' | Offer['family'];

export function useVelocityBook() {
  const [book, setBook] = useState<Offer[] | null>(null);
  const [tape, setTape] = useState<Extract<VelocityTape, { ok: true }> | null>(null);
  const [tapeAt, setTapeAt] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let on = true;
    const candles = new Map<VSymbol, Candle[]>();
    let x: Partial<Record<'ETH' | 'BTC' | 'SOL', { score: number; confidence: number } | null>> = {};
    let legTape: BookTape | null = null;
    const score = () => {
      if (!on) return;
      const cs = Object.fromEntries(VELOCITY_SYMBOLS.map(s => [s, candles.get(s) ?? []])) as Partial<Record<VSymbol, Candle[]>>;
      setBook(buildBook({ now: Date.now() / 1000, candles: cs, x, tape: legTape }));
    };
    const loadCandlesOnce = async () => {
      await Promise.all(VELOCITY_SYMBOLS.map(async s => {
        const cs = await loadCandles(`${s}-MON`, 2).catch(() => [] as Candle[]);
        candles.set(s, cs);
      }));
    };
    const loadX = async () => {
      const snap = await loadFreshSentiment().catch(() => null);
      const t = Math.floor(Date.now() / 1000);
      x = {
        ETH: usableSentiment(snap, 'WETH', t),
        BTC: usableSentiment(snap, 'WBTC', t),
        SOL: usableSentiment(snap, 'SOL', t),
      };
    };
    let tapeBusy = false;
    const loadTape = async () => {
      if (tapeBusy) return;
      tapeBusy = true;
      try {
        const v = await readVelocityTape();
        if (!on) return;
        if (v.ok) {
          legTape = { fear: v.fear, legs: v.legs, crowd: v.crowd, monad: v.monad, market: v.market };
          setTape(v); setTapeAt(Date.now()); setErr(null);
          try { sessionStorage.setItem('pp.tape.last', JSON.stringify(v)); } catch { /* quota */ }
        } else if (!legTape) {
          try {
            const raw = sessionStorage.getItem('pp.tape.last');
            const saved = raw ? JSON.parse(raw) as Extract<VelocityTape, { ok: true }> : null;
            if (saved?.ok) { legTape = { fear: saved.fear, legs: saved.legs, crowd: saved.crowd, monad: saved.monad, market: saved.market }; setTape(saved); setTapeAt(saved.at); }
          } catch { /* ignore a bad cache */ }
          setErr(v.error);
        } else setErr(v.error);
      } catch (e) { if (on) setErr(e instanceof Error ? e.message : 'tape failed'); }
      finally { tapeBusy = false; }
    };
    void (async () => { await Promise.all([loadCandlesOnce(), loadX(), loadTape()]); score(); })();
    const fast = setInterval(() => { if (document.visibilityState === 'visible') void loadTape().then(score); }, TAPE_MS);
    const slow = setInterval(() => { if (document.visibilityState === 'visible') void Promise.all([loadCandlesOnce(), loadX()]).then(score); }, SLOW_MS);
    const clock = setInterval(() => { if (document.visibilityState === 'visible') setNow(Date.now()); }, 1_000);
    return () => { on = false; clearInterval(fast); clearInterval(slow); clearInterval(clock); };
  }, []);
  const live = book?.filter(o => o.pass) ?? [];
  const age = tapeAt == null ? null : Math.max(0, Math.round((now - tapeAt) / 1000));
  return { book, live, tape, age, tapeAt, err };
}

function Row({ o, sign, auto, paused, onTrade }: { o: Offer; sign: boolean; auto?: boolean; paused?: boolean; onTrade?: (o: Offer) => void }) {
  return (
    <div className="grid min-w-0 gap-1 rounded-xl border border-white/10 bg-black/20 px-2 py-2" data-testid={`v-offer-${o.id}`} data-pass={String(o.pass)}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="text-xs font-semibold text-zinc-100">{o.symbol}</span>
        <span className="min-w-0 flex-1 text-xs text-zinc-200">{o.name}</span>
        {o.focus && <Pill tone="monad">Clean</Pill>}
        <Pill tone={o.pass ? 'ok' : 'zinc'}>{o.pass ? 'LIVE' : 'WAIT'}</Pill>
        <span className={`font-mono text-[11px] ${o.score >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{o.score >= 0 ? '+' : ''}{o.score.toFixed(2)}</span>
      </div>
      <p className="text-[11px] leading-4 text-zinc-500">{o.why} Hold {o.holdH}h · stop −{o.lossPct}% · target +{o.targetPct}%.</p>
      {sign && onTrade && <Btn kind="pri" className="min-h-11" onClick={() => onTrade(o)} data-testid={`v-sign-${o.id}`}>Enter</Btn>}
    </div>
  );
}

export function VelocityBook({ canSign, auto, paused, onTrade, onSetup, compact }: {
  canSign: boolean; auto?: boolean; paused?: boolean; onTrade?: (o: Offer) => void; onSetup?: () => void; compact?: boolean;
}) {
  const { book, live, tape, age, err } = useVelocityBook();
  const [fam, setFam] = useState<Family>('live');
  const [flips, setFlips] = useState<{ id: string; symbol: string; name: string; pass: boolean }[]>([]);
  const prev = useMemo(() => new Map<string, boolean>(), []);
  useEffect(() => {
    if (!book) return;
    const next: { id: string; symbol: string; name: string; pass: boolean }[] = [];
    for (const o of book) {
      const was = prev.get(o.id);
      if (was !== undefined && was !== o.pass) next.push({ id: o.id, symbol: o.symbol, name: o.name, pass: o.pass });
      prev.set(o.id, o.pass);
    }
    if (next.length) setFlips(f => [...next.slice(0, 6), ...f].slice(0, 6));
  }, [book, prev]);
  const shown = useMemo(() => {
    const xs = book ?? [];
    if (fam === 'live') return xs.filter(o => o.pass);
    if (fam === 'all') return xs;
    return xs.filter(o => o.family === fam);
  }, [book, fam]);
  const firstSign = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of shown) if (o.focus && o.pass && !m.has(o.symbol)) m.set(o.symbol, o.id);
    return m;
  }, [shown]);
  const chips: { id: Family; label: string }[] = [
    { id: 'live', label: `Live ${live.length}` },
    { id: 'heat', label: 'Heat' },
    { id: 'pulse', label: 'Pulse' },
    { id: 'all', label: `All ${book?.length ?? BOOK_SIZE}` },
    { id: 'tape', label: '1m tape' },
    { id: 'crowd', label: 'Social' },
    { id: 'x', label: 'X' },
    { id: 'dip', label: 'Dip' },
  ];
  return (
    <Card className="grid gap-3" data-testid="velocity-book" data-count={book?.length ?? 0} data-live={live.length}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Zap className="h-5 w-5 shrink-0 text-monad" />
        <h2 className="min-w-0 flex-1 text-lg font-semibold text-zinc-50">Velocity · {BOOK_SIZE} offers</h2>
        <Pill tone="warn">High risk</Pill>
        <Pill tone={live.length ? 'ok' : 'zinc'}>{live.length ? `${live.length} live` : 'Scanning'}</Pill>
      </div>
      {!compact && <p className="text-sm text-zinc-300">{STRATEGIES} templates on WETH, WBTC and cbBTC. SOL is not in the book. A Clean row is one the stream will sign: the Monad pool and the USD tape agree, and the round trip at 1 MON is 1.25% or less. WBTC and cbBTC need about 10 MON before their fee is that small. Nothing is sent without your signature. Not a forecast.</p>}
      <p className="text-[11px] leading-4 text-zinc-500" data-testid="velocity-meta">
        {tape?.sources?.length ? tape.sources.join(' · ') : 'Tape'}
        {tape?.fear != null ? ` · ${tape.fearLabel ?? 'index'} ${tape.fear}` : ''}
        {tape?.legs?.ETH?.m1 != null ? ` · ETH 1m ${tape.legs.ETH.m1 >= 0 ? '+' : ''}${tape.legs.ETH.m1.toFixed(2)}%` : ''}
        {tape?.legs?.BTC?.m1 != null ? ` · BTC 1m ${tape.legs.BTC.m1 >= 0 ? '+' : ''}${tape.legs.BTC.m1.toFixed(2)}%` : ''}
        {tape?.crowd?.ETH?.score != null ? ` · Twits ETH ${tape.crowd.ETH.score >= 0 ? '+' : ''}${tape.crowd.ETH.score.toFixed(2)}` : ''}
        {tape?.crowd?.BTC?.score != null ? ` · BTC ${tape.crowd.BTC.score >= 0 ? '+' : ''}${tape.crowd.BTC.score.toFixed(2)}` : ''}
        {age != null ? ` · refreshed ${age}s ago` : ' · waiting for the tape'}
        . USD and Stocktwits can disagree with the Monad pool. SOL is not offered. The keeper, if you authorised it, is still about every 15 minutes and does not run this book.
      </p>
      {err && <p className="text-xs text-amber-200" data-testid="velocity-err">{err}. Hourly Monad candles still score.</p>}
      {!book && <p className="flex items-center gap-2 text-sm text-zinc-400"><Loader2 className="h-4 w-4 animate-spin" />Scoring {BOOK_SIZE} strategies…</p>}
      <div className="flex max-w-full flex-wrap gap-1" data-testid="velocity-filters">
        {chips.map(c => <button key={c.id} type="button" onClick={() => setFam(c.id)} className={`min-h-11 shrink-0 rounded-xl px-3 text-xs ${fam === c.id ? 'bg-white/10 text-white' : 'text-zinc-400'}`} data-testid={`velocity-filter-${c.id}`}>{c.label}</button>)}
      </div>
      <div className="grid max-h-[28rem] gap-1.5 overflow-y-auto" data-testid="velocity-list">
        {book && !shown.length && <p className="text-sm text-zinc-400">Nothing in this filter is live. Open All {BOOK_SIZE} to see the waits.</p>}
        {shown.map(o => {
          const sign = !!canSign && firstSign.get(o.symbol) === o.id;
          return <Row key={o.id} o={o} sign={sign} auto={auto} paused={paused} onTrade={onTrade} />;
        })}
      </div>
      {!canSign && onSetup && <Btn kind="pri" onClick={onSetup} data-testid="velocity-setup">Set up Momentum to sign a live offer</Btn>}
      {!canSign && !onSetup && !compact && <p className="text-xs text-zinc-500">Connect a wallet to sign. This list does not move funds.</p>}
    </Card>
  );
}

/** One line on My money. Same book, so the home screen shows the live count. */
export function VelocityStrip({ onOpen }: { onOpen: () => void }) {
  const { book, live, age } = useVelocityBook();
  const focused = live.filter(o => o.focus);
  const top = (focused.length ? focused : live).slice(0, 3);
  return (
    <button type="button" onClick={onOpen} className="grid w-full min-w-0 gap-1 rounded-3xl border border-monad/40 bg-monad/10 p-3 text-left" data-testid="velocity-strip">
      <span className="flex min-w-0 flex-wrap items-center gap-2"><Zap className="h-4 w-4 shrink-0 text-monad" /><span className="text-sm font-semibold text-zinc-50">Velocity</span><Pill tone="warn">High risk</Pill><Pill tone={live.length ? 'ok' : 'zinc'}>{book ? `${live.length} of ${BOOK_SIZE} live` : 'Scoring'}</Pill></span>
      <span className="text-xs text-zinc-300">{top.length ? top.map(o => `${o.symbol} ${o.name}`).join(' · ') : 'No template is live this second. The book still re-scores about every few seconds.'}</span>
      <span className="text-[11px] text-zinc-500">{age != null ? `Tape ${age}s ago. ` : ''}Open the book. Nothing sends without a signature.</span>
    </button>
  );
}

const MAJORS: TapeKey[] = ['ETH', 'BTC', 'SOL'];
function pctTxt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '–';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
}
function usdCompact(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return '–';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}k`;
  return `$${Math.round(n)}`;
}
function heatBg(m5: number | null): string {
  if (m5 == null || !Number.isFinite(m5)) return 'rgba(255,255,255,0.04)';
  const a = Math.min(0.55, 0.12 + Math.abs(m5) / 8);
  return m5 >= 0 ? `rgba(16,185,129,${a})` : `rgba(244,63,94,${a})`;
}

/** Rapid Monad heat board. Majors tick with the 2s tape. Pool cells come from the slower board cache. Signing is still one click, one asset. */
export function HeatBoard({ canSign, auto, paused, onTrade, onSetup }: {
  canSign: boolean; auto?: boolean; paused?: boolean; onTrade?: (o: Offer) => void; onSetup?: () => void;
}) {
  const { book, live, tape, age, err } = useVelocityBook();
  const cells = tape?.market ?? [];
  const breadthN = cells.filter(c => (c.liq ?? 0) >= 5_000 || (c.vol ?? 0) >= 1_000);
  const green = breadthN.filter(c => (c.h1 ?? 0) > 0).length;
  const breadth = breadthN.length ? Math.round((green / breadthN.length) * 100) : null;
  const first = new Map<VSymbol, Offer>();
  for (const o of live) {
    if (!o.focus || first.has(o.symbol)) continue;
    if (!tradable(o.symbol, 1, 'MON', o.targetPct)) continue;
    first.set(o.symbol, o);
  }
  const rail = (['WETH', 'WBTC', 'cbBTC'] as const).map(s => first.get(s)).filter((o): o is Offer => !!o);
  return (
    <Card className="grid scroll-mt-20 gap-3" id="heat" data-testid="heat-board" data-cells={cells.length} data-live={rail.length}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Zap className="h-5 w-5 shrink-0 text-monad" />
        <h2 className="min-w-0 flex-1 text-lg font-semibold text-zinc-50">Heat tape</h2>
        <Pill tone="warn">High risk</Pill>
        <Pill tone={breadth != null && breadth >= 60 ? 'ok' : 'zinc'}>{breadth == null ? 'Board loading' : `${breadth}% green 1h`}</Pill>
        <Pill tone={rail.length ? 'ok' : 'zinc'}>{rail.length ? `${rail.length} to sign` : 'No live offer'}</Pill>
      </div>
      <p className="text-sm text-zinc-300">The Monad pool board. A coloured cell is not a trade. Sign is one signature, and only for WETH, or for WBTC and cbBTC when the size clears a 1.25% round trip. SOL is not offered. Everything else is watch-only. Not a forecast.</p>
      <p className="text-[11px] leading-4 text-zinc-500" data-testid="heat-meta">
        {tape?.sources?.length ? tape.sources.join(' · ') : 'Waiting for the tape'}
        {cells.length ? ` · ${cells.length} pools on the board` : ''}
        {age != null ? ` · ${age}s ago` : ''}
        . The keeper, if you authorised it, still runs about every 15 minutes and does not run this board.
      </p>
      {err && <p className="text-xs text-amber-200">{err}</p>}
      <div className="grid grid-cols-3 gap-1.5" data-testid="heat-majors">
        {MAJORS.map(k => {
          const leg = tape?.legs?.[k];
          const crowd = tape?.crowd?.[k];
          return (
            <div key={k} className="min-w-0 rounded-2xl border border-white/10 px-2 py-2" style={{ background: heatBg(leg?.s15 ?? leg?.m1 ?? null) }} data-testid={`heat-major-${k}`}>
              <div className="text-xs font-semibold text-zinc-50">{k}</div>
              <div className="font-mono text-sm tabular-nums text-white">{pctTxt(leg?.s15 ?? null)} <span className="text-[10px] text-zinc-300">15s</span></div>
              <div className="truncate text-[10px] text-zinc-200">1m {pctTxt(leg?.m1)} · buy {leg?.flow == null ? '–' : `${Math.round(leg.flow * 100)}%`}</div>
              <div className="truncate text-[10px] text-zinc-400">Twits {crowd?.score == null ? '–' : crowd.score.toFixed(2)}</div>
            </div>
          );
        })}
      </div>
      {!cells.length && <p className="flex items-center gap-2 text-sm text-zinc-400"><Loader2 className="h-4 w-4 animate-spin" />Pulling the Monad board…</p>}
      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4" data-testid="heat-grid">
        {cells.map(c => <HeatCellView key={`${c.exec ?? c.id}`} c={c} />)}
      </div>
      <div className="grid gap-2" data-testid="heat-rail">
        {!book && <p className="text-sm text-zinc-400">Scoring offers against this tape…</p>}
        {book && !rail.length && <p className="text-sm text-zinc-400">No clean offer this second. The board is still the market. A cell is not a trade.</p>}
        {rail.map(o => (
          <div key={o.id} className="grid min-w-0 gap-1 rounded-2xl border border-monad/50 bg-monad/10 p-2" data-testid={`heat-offer-${o.symbol}`}>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="text-sm font-semibold text-white">{o.symbol}</span>
              <span className="min-w-0 flex-1 text-xs text-zinc-200">{o.name}</span>
              <Pill tone="ok">LIVE</Pill>
            </div>
            <p className="text-[11px] leading-4 text-zinc-400">{o.why}</p>
            {canSign && onTrade && <Btn kind="pri" className="min-h-11" onClick={() => onTrade(o)} data-testid={`heat-sign-${o.symbol}`}>Enter</Btn>}
          </div>
        ))}
        {!canSign && onSetup && <Btn kind="pri" onClick={onSetup} data-testid="heat-setup">Set up Momentum to sign a live offer</Btn>}
      </div>
    </Card>
  );
}

function HeatCellView({ c }: { c: HeatCell }) {
  return (
    <div
      className={`min-w-0 rounded-2xl px-2 py-1.5 ${c.exec ? 'ring-1 ring-monad' : ''}`}
      style={{ background: heatBg(c.m5) }}
      data-testid="heat-cell"
      data-sym={c.sym}
      data-exec={c.exec ?? ''}
      data-m5={c.m5 ?? ''}
    >
      <div className="flex min-w-0 items-center gap-1">
        <span className="truncate text-[11px] font-semibold text-zinc-50">{c.sym}</span>
        {c.exec && <span className="shrink-0 text-[9px] font-medium text-violet-200">SIGN</span>}
      </div>
      <div className={`font-mono text-sm tabular-nums ${c.m5 == null ? 'text-zinc-400' : c.m5 >= 0 ? 'text-emerald-100' : 'text-rose-100'}`}>{pctTxt(c.m5)}</div>
      <div className="truncate text-[10px] text-zinc-200">1h {pctTxt(c.h1)} · {usdCompact(c.vol)}</div>
    </div>
  );
}
